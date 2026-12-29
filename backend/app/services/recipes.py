from __future__ import annotations

import math
import re
from collections import deque
from datetime import datetime, timezone

from fastapi import HTTPException, status
from sqlalchemy import or_, select
from sqlalchemy.orm import Session, selectinload

from app.database import delete_food_fts, sync_food_fts
from app.models.food import Food, FoodNutrient, FoodPortion, Nutrient
from app.models.recipe import Recipe, RecipeIngredient, RecipeTag
from app.models.user import User
from app.services.images import get_food_image_urls_map
from app.services.sharing import get_owner_names_map, get_shared_owner_ids
from app.schemas.recipes import (
    RecipeCreateIn,
    RecipeDetail,
    RecipeIngredientIn,
    RecipeIngredientOut,
    RecipeMacrosOut,
    RecipeNutrientOut,
    RecipeSummary,
    RecipeUpdateIn,
)

OZ_TO_G = 28.349523125
LB_TO_G = 453.59237

VALID_UNIT_TYPES = {"g", "oz", "lb", "portion", "serving", "package"}

REQUIRED_MACROS = ("calories_kcal", "protein_g", "carbs_g", "fat_g")
OPTIONAL_MACROS = (
    "fiber_g",
    "sugar_g",
    "added_sugar_g",
    "saturated_fat_g",
    "trans_fat_g",
    "cholesterol_mg",
    "sodium_mg",
)
ALL_MACROS = REQUIRED_MACROS + OPTIONAL_MACROS


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def format_quantity(quantity: float) -> str:
    return f"{quantity:g}"


_WS_RE = re.compile(r"\s+")


def _normalize_category(raw: str | None) -> str | None:
    if raw is None:
        return None
    cleaned = _WS_RE.sub(" ", raw.strip())
    return cleaned or None


def _normalize_tags(raw_tags: list[str] | None) -> list[str]:
    if not raw_tags:
        return []
    result: list[str] = []
    seen: set[str] = set()
    for raw in raw_tags:
        if not isinstance(raw, str):
            continue
        cleaned = _WS_RE.sub(" ", raw.strip().lower())
        if not cleaned:
            continue
        if len(cleaned) > 32:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Tag '{cleaned}' exceeds 32 characters",
            )
        if cleaned in seen:
            continue
        seen.add(cleaned)
        result.append(cleaned)
        if len(result) >= 10:
            break
    return result


def _sync_recipe_tags(db: Session, recipe: Recipe, normalized_tags: list[str]) -> None:
    desired = set(normalized_tags)
    existing_by_tag = {t.tag: t for t in recipe.tags}
    for tag_str, tag_obj in list(existing_by_tag.items()):
        if tag_str not in desired:
            recipe.tags.remove(tag_obj)
            db.delete(tag_obj)
    for tag_str in normalized_tags:
        if tag_str not in existing_by_tag:
            recipe.tags.append(RecipeTag(recipe_id=recipe.id, tag=tag_str))


def compute_percent_dv_safe(nutrient: Nutrient | None, amount: float) -> float | None:
    if nutrient is None or nutrient.fda_daily_value is None or nutrient.fda_daily_value <= 0:
        return None
    try:
        from app.services.nutrients import compute_percent_dv

        return compute_percent_dv(nutrient, amount)
    except ImportError:
        return round((amount / nutrient.fda_daily_value) * 100.0, 2)


def get_accessible_food(
    db: Session,
    food_id: int,
    user: User,
    *,
    reject_archived: bool = True,
    shared_owner_ids: set[int] | None = None,
) -> Food:
    food = db.scalar(
        select(Food)
        .options(
            selectinload(Food.portions),
            selectinload(Food.nutrient_values).selectinload(FoodNutrient.nutrient),
        )
        .where(Food.id == food_id)
    )
    if food is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Food {food_id} not found",
        )
    if food.owner_user_id is not None and food.owner_user_id != user.id:
        allowed_shared = (
            shared_owner_ids
            if shared_owner_ids is not None
            else set(get_shared_owner_ids(db, user.id))
        )
        if food.owner_user_id not in allowed_shared:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Food {food_id} not found",
            )
    if reject_archived and food.is_archived:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Food '{food.name}' is archived and cannot be used",
        )
    return food


def resolve_food_unit(
    db: Session,
    food: Food,
    quantity: float,
    unit_type: str,
    portion_id: int | None = None,
) -> tuple[float | None, float, str]:
    """Resolve (quantity, unit_type, portion_id) to (resolved_grams, basis_factor, unit_label)."""
    if not math.isfinite(quantity) or quantity <= 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Quantity must be a positive number",
        )
    if unit_type not in VALID_UNIT_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported unit_type '{unit_type}'",
        )
    if not food.basis_amount or food.basis_amount <= 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Food '{food.name}' has an invalid basis_amount",
        )

    qty_str = format_quantity(quantity)

    if unit_type in ("g", "oz", "lb"):
        if unit_type == "g":
            grams = quantity
        elif unit_type == "oz":
            grams = quantity * OZ_TO_G
        else:
            grams = quantity * LB_TO_G

        if food.basis_unit == "g":
            factor = grams / food.basis_amount
        elif food.serving_size_g and food.serving_size_g > 0:
            factor = (grams / food.serving_size_g) / food.basis_amount
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Food '{food.name}' does not define a gram basis or serving weight",
            )
        return grams, factor, f"{qty_str} {unit_type}"

    if unit_type == "serving":
        if food.basis_unit == "serving":
            factor = quantity / food.basis_amount
            grams = (
                quantity * food.serving_size_g
                if food.serving_size_g and food.serving_size_g > 0
                else None
            )
        elif food.serving_size_g and food.serving_size_g > 0:
            grams = quantity * food.serving_size_g
            factor = grams / food.basis_amount
        else:
            default_portion = db.scalar(
                select(FoodPortion).where(
                    FoodPortion.food_id == food.id,
                    FoodPortion.is_default.is_(True),
                    FoodPortion.gram_weight.is_not(None),
                )
            )
            if default_portion and default_portion.gram_weight and default_portion.gram_weight > 0:
                grams = quantity * default_portion.gram_weight
                factor = grams / food.basis_amount
            else:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Food '{food.name}' does not define a serving size in grams",
                )
        noun = "serving" if quantity == 1 else "servings"
        return grams, factor, f"{qty_str} {noun}"

    if unit_type == "package":
        if food.package_weight_g and food.package_weight_g > 0 and food.basis_unit == "g":
            grams = quantity * food.package_weight_g
            factor = grams / food.basis_amount
        elif food.servings_per_package and food.servings_per_package > 0:
            if food.basis_unit == "serving":
                factor = (quantity * food.servings_per_package) / food.basis_amount
                if food.package_weight_g and food.package_weight_g > 0:
                    grams = quantity * food.package_weight_g
                elif food.serving_size_g and food.serving_size_g > 0:
                    grams = quantity * food.servings_per_package * food.serving_size_g
                else:
                    grams = None
            elif food.serving_size_g and food.serving_size_g > 0:
                grams = quantity * food.servings_per_package * food.serving_size_g
                factor = grams / food.basis_amount
            else:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Food '{food.name}' does not define package weight or serving size in grams",
                )
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Food does not define package weight or servings per package",
            )
        noun = "package" if quantity == 1 else "packages"
        return grams, factor, f"{qty_str} {noun}"

    # unit_type == "portion"
    if portion_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="portion_id is required when unit_type is 'portion'",
        )
    portion = db.scalar(
        select(FoodPortion).where(
            FoodPortion.id == portion_id,
            FoodPortion.food_id == food.id,
        )
    )
    if portion is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Portion {portion_id} not found for food '{food.name}'",
        )

    if portion.gram_weight is not None and portion.gram_weight > 0:
        grams = quantity * portion.gram_weight
        if food.basis_unit == "g":
            factor = grams / food.basis_amount
        elif food.serving_size_g and food.serving_size_g > 0:
            factor = (grams / food.serving_size_g) / food.basis_amount
        elif portion.serving_multiplier is not None and portion.serving_multiplier > 0:
            factor = (quantity * portion.serving_multiplier) / food.basis_amount
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Food '{food.name}' does not define a serving weight in grams",
            )
    elif portion.serving_multiplier is not None and portion.serving_multiplier > 0:
        if food.basis_unit == "serving":
            factor = (quantity * portion.serving_multiplier) / food.basis_amount
            grams = (
                quantity * portion.serving_multiplier * food.serving_size_g
                if food.serving_size_g and food.serving_size_g > 0
                else None
            )
        elif food.serving_size_g and food.serving_size_g > 0:
            grams = quantity * portion.serving_multiplier * food.serving_size_g
            factor = grams / food.basis_amount
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Food '{food.name}' cannot resolve portion multiplier without a gram serving size",
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Portion '{portion.label}' does not define gram_weight or serving_multiplier",
        )

    return grams, factor, f"{qty_str} × {portion.label}"


def _format_ingredient_unit_label(ing: RecipeIngredient) -> str:
    qty_str = format_quantity(ing.quantity)
    if ing.unit_type in ("g", "oz", "lb"):
        return f"{qty_str} {ing.unit_type}"
    if ing.unit_type == "serving":
        noun = "serving" if ing.quantity == 1 else "servings"
        return f"{qty_str} {noun}"
    if ing.unit_type == "package":
        noun = "package" if ing.quantity == 1 else "packages"
        return f"{qty_str} {noun}"
    if ing.portion is not None:
        return f"{qty_str} × {ing.portion.label}"
    return f"{qty_str} portion"


def _match_portion_by_grams(
    portions: list[FoodPortion],
    per_unit_g: float,
) -> FoodPortion | None:
    if per_unit_g <= 0:
        return None
    tolerance = max(0.5, 0.01 * per_unit_g)
    best: FoodPortion | None = None
    best_diff = float("inf")
    for portion in portions:
        if portion.gram_weight is None or portion.gram_weight <= 0:
            continue
        diff = abs(float(portion.gram_weight) - per_unit_g)
        if diff <= tolerance and diff < best_diff:
            best = portion
            best_diff = diff
    return best


def _heal_orphaned_portion_ingredient(
    ing_food: Food,
    quantity: float,
    resolved_grams: float | None,
) -> tuple[str, float, int | None, FoodPortion | None]:
    portions = list(ing_food.portions or [])
    if resolved_grams is not None and resolved_grams > 0 and quantity > 0:
        per_unit_g = float(resolved_grams) / float(quantity)
        matched = _match_portion_by_grams(portions, per_unit_g)
        if matched is not None:
            return ("portion", quantity, matched.id, matched)
        return ("g", round(float(resolved_grams), 2), None, None)

    default_portion = next((p for p in portions if p.is_default), None)
    if default_portion is not None:
        return ("portion", quantity, default_portion.id, default_portion)
    return ("portion", quantity, None, None)


def _format_ingredient_unit_label_values(
    quantity: float,
    unit_type: str,
    portion: FoodPortion | None,
) -> str:
    qty_str = format_quantity(quantity)
    if unit_type in ("g", "oz", "lb"):
        return f"{qty_str} {unit_type}"
    if unit_type == "serving":
        noun = "serving" if quantity == 1 else "servings"
        return f"{qty_str} {noun}"
    if unit_type == "package":
        noun = "package" if quantity == 1 else "packages"
        return f"{qty_str} {noun}"
    if portion is not None:
        return f"{qty_str} × {portion.label}"
    return f"{qty_str} portion"


def _load_recipe_full(db: Session, recipe_id: int) -> Recipe | None:
    return db.scalar(
        select(Recipe)
        .options(
            selectinload(Recipe.food)
            .selectinload(Food.nutrient_values)
            .selectinload(FoodNutrient.nutrient),
            selectinload(Recipe.food).selectinload(Food.portions),
            selectinload(Recipe.ingredients)
            .selectinload(RecipeIngredient.ingredient_food)
            .selectinload(Food.nutrient_values)
            .selectinload(FoodNutrient.nutrient),
            selectinload(Recipe.ingredients)
            .selectinload(RecipeIngredient.ingredient_food)
            .selectinload(Food.portions),
            selectinload(Recipe.ingredients).selectinload(RecipeIngredient.portion),
            selectinload(Recipe.tags),
        )
        .where(Recipe.id == recipe_id)
    )


def _get_recipe_for_viewer(
    db: Session,
    recipe_id: int,
    user: User,
    *,
    require_owner: bool = False,
) -> Recipe:
    recipe = _load_recipe_full(db, recipe_id)
    if recipe is None or recipe.food is None or recipe.food.is_archived:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Recipe not found",
        )
    if recipe.owner_user_id == user.id:
        return recipe
    shared_owner_ids = set(get_shared_owner_ids(db, user.id))
    if recipe.owner_user_id in shared_owner_ids:
        if require_owner:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You do not have permission to modify this recipe",
            )
        return recipe
    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail="Recipe not found",
    )


def _check_no_cycle(
    db: Session,
    target_food_id: int,
    ingredient_food_ids: list[int],
) -> None:
    """Reject if target_food_id is reachable from any ingredient_food_id via recipe nesting."""
    visited: set[int] = set()
    stack: list[int] = list(ingredient_food_ids)

    while stack:
        current_food_id = stack.pop()
        if current_food_id == target_food_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Circular recipe reference detected",
            )
        if current_food_id in visited:
            continue
        visited.add(current_food_id)

        child_recipe = db.scalar(
            select(Recipe)
            .options(selectinload(Recipe.ingredients))
            .where(Recipe.food_id == current_food_id)
        )
        if child_recipe is not None:
            for child_ing in child_recipe.ingredients:
                if child_ing.ingredient_food_id not in visited:
                    stack.append(child_ing.ingredient_food_id)


def _upsert_standard_recipe_portions(
    db: Session,
    food: Food,
    servings_yield: float,
    total_cooked_weight_g: float | None,
) -> None:
    """Update backing Food's standard portions in place to preserve FoodPortion IDs."""
    existing_by_label = {p.label: p for p in food.portions}

    if total_cooked_weight_g is not None and total_cooked_weight_g > 0:
        serving_spec = {
            "gram_weight": total_cooked_weight_g / servings_yield,
            "serving_multiplier": 1.0,
            "is_default": True,
        }
        whole_spec = {
            "gram_weight": total_cooked_weight_g,
            "serving_multiplier": servings_yield,
            "is_default": False,
        }
    else:
        serving_spec = {
            "gram_weight": None,
            "serving_multiplier": 1.0,
            "is_default": True,
        }
        whole_spec = {
            "gram_weight": None,
            "serving_multiplier": servings_yield,
            "is_default": False,
        }

    for label, spec in (("1 serving", serving_spec), ("1 whole recipe", whole_spec)):
        portion = existing_by_label.get(label)
        if portion is None:
            portion = FoodPortion(
                food_id=food.id,
                label=label,
                gram_weight=spec["gram_weight"],
                serving_multiplier=spec["serving_multiplier"],
                is_default=spec["is_default"],
            )
            db.add(portion)
            food.portions.append(portion)
        else:
            portion.gram_weight = spec["gram_weight"]
            portion.serving_multiplier = spec["serving_multiplier"]
            portion.is_default = spec["is_default"]


def _recompute_recipe_backing_food(db: Session, recipe: Recipe) -> None:
    """Re-resolve ingredients, aggregate nutrients, update backing Food & FTS."""
    food = recipe.food

    macro_totals: dict[str, float] = {field: 0.0 for field in ALL_MACROS}
    optional_present: dict[str, bool] = {field: False for field in OPTIONAL_MACROS}
    micro_totals: dict[int, float] = {}

    for ing in recipe.ingredients:
        ing_food = ing.ingredient_food
        resolved_grams, basis_factor, _label = resolve_food_unit(
            db,
            ing_food,
            ing.quantity,
            ing.unit_type,
            ing.portion_id,
        )
        ing.resolved_grams = resolved_grams
        ing.basis_factor = basis_factor

        for field in REQUIRED_MACROS:
            val = getattr(ing_food, field)
            macro_totals[field] += float(val or 0.0) * basis_factor
        for field in OPTIONAL_MACROS:
            val = getattr(ing_food, field)
            if val is not None:
                optional_present[field] = True
                macro_totals[field] += float(val) * basis_factor

        for fn in ing_food.nutrient_values:
            micro_totals[fn.nutrient_id] = (
                micro_totals.get(fn.nutrient_id, 0.0) + float(fn.amount_per_basis) * basis_factor
            )

    if recipe.total_cooked_weight_g is not None and recipe.total_cooked_weight_g > 0:
        scale = 100.0 / recipe.total_cooked_weight_g
        food.basis_unit = "g"
        food.basis_amount = 100.0
        food.serving_size_g = recipe.total_cooked_weight_g / recipe.servings_yield
        food.serving_description = "1 serving"
        food.package_weight_g = recipe.total_cooked_weight_g
        food.servings_per_package = recipe.servings_yield
    else:
        scale = 1.0 / recipe.servings_yield
        food.basis_unit = "serving"
        food.basis_amount = 1.0
        food.serving_size_g = None
        food.serving_description = "1 serving"
        food.package_weight_g = None
        food.servings_per_package = recipe.servings_yield

    for field in REQUIRED_MACROS:
        setattr(food, field, macro_totals[field] * scale)
    for field in OPTIONAL_MACROS:
        if optional_present[field]:
            setattr(food, field, macro_totals[field] * scale)
        else:
            setattr(food, field, None)

    food.updated_at = utcnow()
    recipe.updated_at = utcnow()

    _upsert_standard_recipe_portions(
        db,
        food,
        recipe.servings_yield,
        recipe.total_cooked_weight_g,
    )

    existing_nutrients = {fn.nutrient_id: fn for fn in food.nutrient_values}
    for nutrient_id, total_amount in micro_totals.items():
        scaled_amount = total_amount * scale
        existing = existing_nutrients.pop(nutrient_id, None)
        if existing is not None:
            existing.amount_per_basis = scaled_amount
        else:
            fn = FoodNutrient(
                food_id=food.id,
                nutrient_id=nutrient_id,
                amount_per_basis=scaled_amount,
            )
            db.add(fn)
            food.nutrient_values.append(fn)

    for stale in existing_nutrients.values():
        food.nutrient_values.remove(stale)
        db.delete(stale)

    db.flush()
    sync_food_fts(db, food)


def _recalculate_ancestors(db: Session, root_recipe: Recipe) -> None:
    """Topologically recompute all parent recipes that depend on root_recipe."""
    # 1. Discover all ancestor recipes via BFS upward.
    ancestors: dict[int, Recipe] = {}
    children_map: dict[int, set[int]] = {}
    parents_map: dict[int, set[int]] = {}

    queue: deque[Recipe] = deque([root_recipe])
    seen_food_ids: set[int] = {root_recipe.food_id}

    while queue:
        current = queue.popleft()
        parent_recipes = list(
            db.scalars(
                select(Recipe)
                .join(RecipeIngredient, RecipeIngredient.recipe_id == Recipe.id)
                .where(RecipeIngredient.ingredient_food_id == current.food_id)
                .distinct()
            )
        )
        for parent in parent_recipes:
            if parent.id == root_recipe.id:
                continue
            parents_map.setdefault(current.id, set()).add(parent.id)
            children_map.setdefault(parent.id, set()).add(current.id)
            if parent.id not in ancestors:
                ancestors[parent.id] = parent
                if parent.food_id not in seen_food_ids:
                    seen_food_ids.add(parent.food_id)
                    queue.append(parent)

    if not ancestors:
        return

    # 2. Kahn's topological sort over the ancestor subgraph (root already recomputed).
    in_degree: dict[int, int] = {}
    for aid in ancestors:
        deps_in_ancestors = children_map.get(aid, set()) & ancestors.keys()
        in_degree[aid] = len(deps_in_ancestors)

    ready = deque(aid for aid, deg in in_degree.items() if deg == 0)
    processed: set[int] = set()

    while ready:
        aid = ready.popleft()
        processed.add(aid)
        # Re-load with eager relationships so child food values are fresh.
        loaded = _load_recipe_full(db, aid)
        if loaded is not None:
            _recompute_recipe_backing_food(db, loaded)
        for pid in parents_map.get(aid, set()):
            if pid in in_degree:
                in_degree[pid] -= 1
                if in_degree[pid] == 0:
                    ready.append(pid)


def _compute_recipe_totals_for_response(
    recipe: Recipe,
) -> tuple[RecipeMacrosOut, RecipeMacrosOut, list[RecipeNutrientOut], list[RecipeNutrientOut]]:
    """Compute exact total and per-serving macros/micronutrients from backing food."""
    food = recipe.food
    if recipe.total_cooked_weight_g is not None and recipe.total_cooked_weight_g > 0:
        total_factor = recipe.total_cooked_weight_g / food.basis_amount
    else:
        total_factor = recipe.servings_yield / food.basis_amount

    per_serving_factor = total_factor / recipe.servings_yield

    def build_macros(factor: float) -> RecipeMacrosOut:
        return RecipeMacrosOut(
            calories_kcal=float(food.calories_kcal or 0.0) * factor,
            protein_g=float(food.protein_g or 0.0) * factor,
            carbs_g=float(food.carbs_g or 0.0) * factor,
            fat_g=float(food.fat_g or 0.0) * factor,
            fiber_g=(float(food.fiber_g) * factor) if food.fiber_g is not None else None,
            sugar_g=(float(food.sugar_g) * factor) if food.sugar_g is not None else None,
            added_sugar_g=(
                float(food.added_sugar_g) * factor if food.added_sugar_g is not None else None
            ),
            saturated_fat_g=(
                float(food.saturated_fat_g) * factor
                if food.saturated_fat_g is not None
                else None
            ),
            trans_fat_g=(
                float(food.trans_fat_g) * factor if food.trans_fat_g is not None else None
            ),
            cholesterol_mg=(
                float(food.cholesterol_mg) * factor
                if food.cholesterol_mg is not None
                else None
            ),
            sodium_mg=(float(food.sodium_mg) * factor) if food.sodium_mg is not None else None,
        )

    total_micros: list[RecipeNutrientOut] = []
    per_serving_micros: list[RecipeNutrientOut] = []

    sorted_fns = sorted(
        food.nutrient_values,
        key=lambda fn: (fn.nutrient.category, fn.nutrient.name) if fn.nutrient else ("", ""),
    )
    for fn in sorted_fns:
        n = fn.nutrient
        if n is None:
            continue
        t_amt = float(fn.amount_per_basis) * total_factor
        s_amt = float(fn.amount_per_basis) * per_serving_factor
        total_micros.append(
            RecipeNutrientOut(
                key=n.key,
                name=n.name,
                unit=n.unit,
                category=n.category,
                amount=t_amt,
                fda_daily_value=n.fda_daily_value,
                percent_dv=compute_percent_dv_safe(n, t_amt),
            )
        )
        per_serving_micros.append(
            RecipeNutrientOut(
                key=n.key,
                name=n.name,
                unit=n.unit,
                category=n.category,
                amount=s_amt,
                fda_daily_value=n.fda_daily_value,
                percent_dv=compute_percent_dv_safe(n, s_amt),
            )
        )

    return build_macros(total_factor), build_macros(per_serving_factor), total_micros, per_serving_micros


def serialize_recipe_summary(
    recipe: Recipe,
    *,
    viewer_user_id: int | None = None,
    owner_names: dict[int, str] | None = None,
    image_urls: dict[int, str] | None = None,
) -> RecipeSummary:
    total_macros, per_serving, _t_micro, _s_micro = _compute_recipe_totals_for_response(recipe)
    is_owner = True if viewer_user_id is None else (recipe.owner_user_id == viewer_user_id)
    owner_name = None if is_owner else (owner_names or {}).get(recipe.owner_user_id)
    return RecipeSummary(
        id=recipe.id,
        food_id=recipe.food_id,
        owner_user_id=recipe.owner_user_id,
        owner_name=owner_name,
        is_owner=is_owner,
        name=recipe.food.name,
        category=recipe.food.category,
        tags=[t.tag for t in recipe.tags],
        image_url=(image_urls or {}).get(recipe.food_id),
        servings_yield=recipe.servings_yield,
        total_cooked_weight_g=recipe.total_cooked_weight_g,
        ingredient_count=len(recipe.ingredients),
        per_serving=per_serving,
        total_macros=total_macros,
        created_at=recipe.created_at,
        updated_at=recipe.updated_at,
    )


def serialize_recipe_detail(
    recipe: Recipe,
    *,
    viewer_user_id: int | None = None,
    owner_names: dict[int, str] | None = None,
    image_urls: dict[int, str] | None = None,
) -> RecipeDetail:
    total_macros, per_serving, total_micros, per_serving_micros = (
        _compute_recipe_totals_for_response(recipe)
    )
    is_owner = True if viewer_user_id is None else (recipe.owner_user_id == viewer_user_id)
    owner_name = None if is_owner else (owner_names or {}).get(recipe.owner_user_id)
    ingredient_outs: list[RecipeIngredientOut] = []
    for ing in sorted(recipe.ingredients, key=lambda x: x.sort_order):
        ing_food = ing.ingredient_food
        factor = ing.basis_factor
        eff_unit = ing.unit_type
        eff_qty = ing.quantity
        eff_portion_id = ing.portion_id
        eff_portion = ing.portion
        if eff_unit == "portion" and (eff_portion_id is None or eff_portion is None):
            eff_unit, eff_qty, eff_portion_id, eff_portion = (
                _heal_orphaned_portion_ingredient(
                    ing_food, ing.quantity, ing.resolved_grams
                )
            )
        ingredient_outs.append(
            RecipeIngredientOut(
                id=ing.id,
                ingredient_food_id=ing.ingredient_food_id,
                ingredient_name=ing_food.name,
                ingredient_brand=ing_food.brand,
                quantity=eff_qty,
                unit_type=eff_unit,
                portion_id=eff_portion_id,
                portion_label=eff_portion.label if eff_portion else None,
                unit_label=_format_ingredient_unit_label_values(
                    eff_qty, eff_unit, eff_portion
                ),
                resolved_grams=ing.resolved_grams,
                basis_factor=factor,
                sort_order=ing.sort_order,
                calories_kcal=float(ing_food.calories_kcal or 0.0) * factor,
                protein_g=float(ing_food.protein_g or 0.0) * factor,
                carbs_g=float(ing_food.carbs_g or 0.0) * factor,
                fat_g=float(ing_food.fat_g or 0.0) * factor,
            )
        )

    return RecipeDetail(
        id=recipe.id,
        food_id=recipe.food_id,
        owner_user_id=recipe.owner_user_id,
        owner_name=owner_name,
        is_owner=is_owner,
        name=recipe.food.name,
        category=recipe.food.category,
        tags=[t.tag for t in recipe.tags],
        image_url=(image_urls or {}).get(recipe.food_id),
        instructions=recipe.instructions,
        servings_yield=recipe.servings_yield,
        total_cooked_weight_g=recipe.total_cooked_weight_g,
        basis_unit=recipe.food.basis_unit,
        basis_amount=recipe.food.basis_amount,
        serving_size_g=recipe.food.serving_size_g,
        ingredient_count=len(ingredient_outs),
        per_serving=per_serving,
        total_macros=total_macros,
        ingredients=ingredient_outs,
        micronutrients_total=total_micros,
        micronutrients_per_serving=per_serving_micros,
        created_at=recipe.created_at,
        updated_at=recipe.updated_at,
    )


def _validate_and_build_ingredients(
    db: Session,
    recipe: Recipe,
    items: list[RecipeIngredientIn],
    user: User,
    *,
    existing_ingredients: list[RecipeIngredient] | None = None,
) -> list[RecipeIngredient]:
    built: list[RecipeIngredient] = []
    shared_ids = set(get_shared_owner_ids(db, user.id))
    orphaned_existing = [
        old
        for old in (existing_ingredients or [])
        if old.unit_type == "portion" and (old.portion_id is None or old.portion is None)
    ]
    used_orphan_ids: set[int] = set()

    for idx, item in enumerate(items):
        ing_food = get_accessible_food(
            db,
            item.ingredient_food_id,
            user,
            reject_archived=True,
            shared_owner_ids=shared_ids,
        )
        eff_unit = item.unit_type
        eff_qty = item.quantity
        eff_portion_id = item.portion_id

        if eff_unit == "portion" and eff_portion_id is None and orphaned_existing:
            matches = [
                old
                for old in orphaned_existing
                if old.id not in used_orphan_ids
                and old.ingredient_food_id == item.ingredient_food_id
            ]
            if matches:
                exact_qty = next(
                    (old for old in matches if abs(old.quantity - item.quantity) < 1e-6),
                    matches[0],
                )
                used_orphan_ids.add(exact_qty.id)
                eff_unit, eff_qty, eff_portion_id, _healed_portion = (
                    _heal_orphaned_portion_ingredient(
                        ing_food, item.quantity, exact_qty.resolved_grams
                    )
                )

        resolved_grams, basis_factor, _label = resolve_food_unit(
            db,
            ing_food,
            eff_qty,
            eff_unit,
            eff_portion_id,
        )
        portion = None
        if eff_unit == "portion" and eff_portion_id is not None:
            portion = db.get(FoodPortion, eff_portion_id)

        ing = RecipeIngredient(
            recipe_id=recipe.id,
            ingredient_food_id=ing_food.id,
            quantity=eff_qty,
            unit_type=eff_unit,
            portion_id=eff_portion_id if eff_unit == "portion" else None,
            resolved_grams=resolved_grams,
            basis_factor=basis_factor,
            sort_order=idx,
        )
        ing.ingredient_food = ing_food
        ing.portion = portion
        built.append(ing)
    return built


def list_recipes(
    db: Session,
    user: User,
    *,
    q: str | None = None,
    category: str | None = None,
    tag: str | None = None,
) -> list[RecipeSummary]:
    shared_owner_ids = get_shared_owner_ids(db, user.id)
    visibility = (
        or_(Recipe.owner_user_id == user.id, Recipe.owner_user_id.in_(shared_owner_ids))
        if shared_owner_ids
        else (Recipe.owner_user_id == user.id)
    )
    recipes = list(
        db.scalars(
            select(Recipe)
            .join(Food, Recipe.food_id == Food.id)
            .options(
                selectinload(Recipe.food)
                .selectinload(Food.nutrient_values)
                .selectinload(FoodNutrient.nutrient),
                selectinload(Recipe.ingredients),
                selectinload(Recipe.tags),
            )
            .where(
                visibility,
                Food.is_archived.is_(False),
            )
            .order_by(Recipe.updated_at.desc(), Recipe.id.desc())
        )
    )

    norm_category = _normalize_category(category)
    if norm_category is not None:
        cat_lower = norm_category.lower()
        if cat_lower == "uncategorized":
            recipes = [r for r in recipes if r.food.category is None]
        else:
            recipes = [
                r for r in recipes if (r.food.category or "").lower() == cat_lower
            ]

    norm_tag = _WS_RE.sub(" ", tag.strip().lower()) if tag else ""
    if norm_tag:
        recipes = [
            r for r in recipes if any(t.tag.lower() == norm_tag for t in r.tags)
        ]

    norm_q = q.strip().lower() if q else ""
    if norm_q:
        recipes = [
            r
            for r in recipes
            if norm_q in (r.food.name or "").lower()
            or norm_q in (r.food.category or "").lower()
            or any(norm_q in t.tag.lower() for t in r.tags)
        ]

    owner_names = get_owner_names_map(
        db,
        {r.owner_user_id for r in recipes if r.owner_user_id != user.id},
    )
    image_urls = get_food_image_urls_map(
        db,
        [r.food_id for r in recipes],
        user.id,
        shared_owner_ids=shared_owner_ids,
    )
    return [
        serialize_recipe_summary(
            r,
            viewer_user_id=user.id,
            owner_names=owner_names,
            image_urls=image_urls,
        )
        for r in recipes
    ]


def get_recipe_detail(db: Session, recipe_id: int, user: User) -> RecipeDetail:
    recipe = _get_recipe_for_viewer(db, recipe_id, user, require_owner=False)
    owner_names = (
        get_owner_names_map(db, (recipe.owner_user_id,))
        if recipe.owner_user_id != user.id
        else {}
    )
    image_urls = get_food_image_urls_map(db, [recipe.food_id], user.id)
    return serialize_recipe_detail(
        recipe,
        viewer_user_id=user.id,
        owner_names=owner_names,
        image_urls=image_urls,
    )


def create_recipe(db: Session, payload: RecipeCreateIn, user: User) -> RecipeDetail:
    name = payload.name.strip()
    if not name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Recipe name cannot be empty",
        )
    normalized_category = _normalize_category(payload.category)
    normalized_tags = _normalize_tags(payload.tags)

    backing_food = Food(
        owner_user_id=user.id,
        source="recipe",
        name=name,
        category=normalized_category,
        basis_unit="g" if (payload.total_cooked_weight_g and payload.total_cooked_weight_g > 0) else "serving",
        basis_amount=100.0 if (payload.total_cooked_weight_g and payload.total_cooked_weight_g > 0) else 1.0,
        servings_per_package=payload.servings_yield,
        calories_kcal=0.0,
        protein_g=0.0,
        carbs_g=0.0,
        fat_g=0.0,
    )
    db.add(backing_food)
    db.flush()

    recipe = Recipe(
        food_id=backing_food.id,
        owner_user_id=user.id,
        servings_yield=payload.servings_yield,
        total_cooked_weight_g=payload.total_cooked_weight_g,
        instructions=payload.instructions,
    )
    recipe.food = backing_food
    db.add(recipe)
    db.flush()

    _sync_recipe_tags(db, recipe, normalized_tags)

    built_ingredients = _validate_and_build_ingredients(db, recipe, payload.ingredients, user)
    for ing in built_ingredients:
        db.add(ing)
        recipe.ingredients.append(ing)
    db.flush()

    _recompute_recipe_backing_food(db, recipe)
    db.commit()

    refreshed = _load_recipe_full(db, recipe.id)
    assert refreshed is not None
    image_urls = get_food_image_urls_map(db, [refreshed.food_id], user.id)
    return serialize_recipe_detail(
        refreshed,
        viewer_user_id=user.id,
        image_urls=image_urls,
    )


def update_recipe(
    db: Session,
    recipe_id: int,
    payload: RecipeUpdateIn,
    user: User,
) -> RecipeDetail:
    recipe = _get_recipe_for_viewer(db, recipe_id, user, require_owner=True)

    name = payload.name.strip()
    if not name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Recipe name cannot be empty",
        )
    normalized_category = _normalize_category(payload.category)
    normalized_tags = _normalize_tags(payload.tags)

    # Validate ingredients & check cycles before mutating.
    ingredient_food_ids = [item.ingredient_food_id for item in payload.ingredients]
    _check_no_cycle(db, recipe.food_id, ingredient_food_ids)
    built_ingredients = _validate_and_build_ingredients(
        db,
        recipe,
        payload.ingredients,
        user,
        existing_ingredients=list(recipe.ingredients),
    )

    # Apply metadata changes.
    recipe.food.name = name
    recipe.food.category = normalized_category
    recipe.instructions = payload.instructions
    recipe.servings_yield = payload.servings_yield
    recipe.total_cooked_weight_g = payload.total_cooked_weight_g
    _sync_recipe_tags(db, recipe, normalized_tags)

    # Replace ingredients.
    for old_ing in list(recipe.ingredients):
        recipe.ingredients.remove(old_ing)
        db.delete(old_ing)
    db.flush()

    for ing in built_ingredients:
        db.add(ing)
        recipe.ingredients.append(ing)
    db.flush()

    _recompute_recipe_backing_food(db, recipe)
    _recalculate_ancestors(db, recipe)
    db.commit()

    refreshed = _load_recipe_full(db, recipe.id)
    assert refreshed is not None
    image_urls = get_food_image_urls_map(db, [refreshed.food_id], user.id)
    return serialize_recipe_detail(
        refreshed,
        viewer_user_id=user.id,
        image_urls=image_urls,
    )


def delete_recipe(db: Session, recipe_id: int, user: User) -> None:
    recipe = _get_recipe_for_viewer(db, recipe_id, user, require_owner=True)
    recipe.food.is_archived = True
    recipe.food.updated_at = utcnow()
    delete_food_fts(db, recipe.food.id)
    db.commit()
