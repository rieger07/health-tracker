from __future__ import annotations

import re

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import desc, func, or_, select, text
from sqlalchemy.orm import Session, selectinload

from app.database import delete_food_fts, get_db, sync_food_fts
from app.models.food import Food, FoodNutrient, FoodPortion
from app.models.log import FoodLog
from app.models.recipe import Recipe
from app.models.user import User
from app.schemas.foods import (
    FoodCreateInput,
    FoodDetail,
    FoodPortionIn,
    FoodSource,
    FoodSummary,
    FoodUpdateInput,
    NutrientAmount,
)
from app.services.auth import get_current_user
from app.services.nutrients import compute_percent_dv, get_nutrient_map_by_key

router = APIRouter(prefix="/foods", tags=["foods"])

ALLOWED_USER_CREATE_SOURCES = {"custom", "gemini_label"}

_SOURCE_RANK: dict[str, int] = {
    "usda_foundation": 0,
    "usda_sr_legacy": 1,
    "recipe": 2,
    "custom": 3,
    "gemini_label": 4,
    "open_food_facts": 5,
}


def sanitize_fts_query(raw_query: str) -> str:
    """Convert free-text user input into a safe FTS5 MATCH prefix query."""
    tokens = re.findall(r"[A-Za-z0-9]+", raw_query)
    if not tokens:
        return ""
    return " ".join(f'"{token}"*' for token in tokens)


def _visible_food_condition(user_id: int):
    return or_(Food.owner_user_id.is_(None), Food.owner_user_id == user_id)


def _build_food_detail(db: Session, food: Food) -> FoodDetail:
    micronutrients: list[NutrientAmount] = []
    for fn in sorted(food.nutrient_values, key=lambda item: item.nutrient.name):
        nutrient = fn.nutrient
        micronutrients.append(
            NutrientAmount(
                key=nutrient.key,
                name=nutrient.name,
                unit=nutrient.unit,
                category=nutrient.category,
                amount=round(float(fn.amount_per_basis), 4),
                fda_daily_value=nutrient.fda_daily_value,
                percent_dv=compute_percent_dv(nutrient, fn.amount_per_basis),
            )
        )

    recipe_id: int | None = None
    if food.source == "recipe":
        recipe_id = db.scalar(select(Recipe.id).where(Recipe.food_id == food.id))

    detail = FoodDetail.model_validate(food)
    detail.micronutrients = micronutrients
    detail.recipe_id = recipe_id
    return detail


def _load_food_with_relations(db: Session, food_id: int) -> Food | None:
    stmt = (
        select(Food)
        .options(
            selectinload(Food.portions),
            selectinload(Food.nutrient_values).selectinload(FoodNutrient.nutrient),
        )
        .where(Food.id == food_id)
    )
    return db.scalar(stmt)


def _apply_portions(
    db: Session,
    food: Food,
    portions_in: list[FoodPortionIn] | None,
    *,
    auto_defaults: bool,
) -> None:
    has_default = False
    has_package = False

    if portions_in is not None:
        for p in portions_in:
            if p.is_default:
                has_default = True
            if "package" in p.label.lower():
                has_package = True
            db.add(
                FoodPortion(
                    food_id=food.id,
                    label=p.label.strip(),
                    gram_weight=p.gram_weight,
                    serving_multiplier=p.serving_multiplier,
                    is_default=p.is_default,
                )
            )

    if auto_defaults:
        if food.serving_size_g is not None and not has_default:
            db.add(
                FoodPortion(
                    food_id=food.id,
                    label=food.serving_description or "1 serving",
                    gram_weight=food.serving_size_g,
                    serving_multiplier=1.0,
                    is_default=True,
                )
            )
        if food.package_weight_g is not None and not has_package:
            db.add(
                FoodPortion(
                    food_id=food.id,
                    label="1 package",
                    gram_weight=food.package_weight_g,
                    serving_multiplier=food.servings_per_package,
                    is_default=False,
                )
            )


def _apply_micronutrients(
    db: Session,
    food: Food,
    micronutrients_in: dict[str, float] | None,
) -> None:
    if micronutrients_in is None:
        return
    nutrient_map = get_nutrient_map_by_key(db)
    for key, val in micronutrients_in.items():
        nutrient = nutrient_map.get(key)
        if nutrient is None or val is None or val < 0:
            continue
        db.add(
            FoodNutrient(
                food_id=food.id,
                nutrient_id=nutrient.id,
                amount_per_basis=float(val),
            )
        )


def _search_foods_impl(
    db: Session,
    current_user: User,
    q: str,
    source: FoodSource | None,
    limit: int,
    offset: int,
) -> list[FoodSummary]:
    cleaned_q = q.strip()
    if not cleaned_q:
        # Recent logs first (distinct food_id ordered by latest created_at desc)
        recent_stmt = (
            select(FoodLog.food_id, func.max(FoodLog.created_at).label("last_used"))
            .join(Food, Food.id == FoodLog.food_id)
            .where(
                FoodLog.user_id == current_user.id,
                FoodLog.food_id.is_not(None),
                Food.is_archived.is_(False),
                _visible_food_condition(current_user.id),
            )
            .group_by(FoodLog.food_id)
            .order_by(desc("last_used"))
        )
        if source is not None:
            recent_stmt = recent_stmt.where(Food.source == source)

        recent_rows = db.execute(recent_stmt.offset(offset).limit(limit)).all()
        if recent_rows:
            ordered_ids = [row.food_id for row in recent_rows]
            foods_by_id = {
                f.id: f
                for f in db.scalars(select(Food).where(Food.id.in_(ordered_ids))).all()
            }
            return [
                FoodSummary.model_validate(foods_by_id[fid])
                for fid in ordered_ids
                if fid in foods_by_id
            ]

        # Fallback to popular starter foods when user has no logs yet
        if offset > 0:
            return []
        fallback_stmt = select(Food).where(
            Food.is_archived.is_(False),
            _visible_food_condition(current_user.id),
        )
        if source is not None:
            fallback_stmt = fallback_stmt.where(Food.source == source)
        candidates = db.scalars(fallback_stmt).all()
        candidates_sorted = sorted(
            candidates,
            key=lambda f: (_SOURCE_RANK.get(f.source, 99), f.name.lower()),
        )
        return [
            FoodSummary.model_validate(f)
            for f in candidates_sorted[offset : offset + limit]
        ]

    fts_query = sanitize_fts_query(cleaned_q)
    if not fts_query:
        return []

    params: dict[str, object] = {
        "match_query": fts_query,
        "user_id": current_user.id,
    }
    source_clause = ""
    if source is not None:
        source_clause = "AND f.source = :source"
        params["source"] = source

    sql = text(
        f"""
        SELECT f.id, bm25(foods_fts) AS bm25_score
        FROM foods_fts
        JOIN foods f ON f.id = CAST(foods_fts.food_id AS INTEGER)
        WHERE foods_fts MATCH :match_query
          AND f.is_archived = 0
          AND (f.owner_user_id IS NULL OR f.owner_user_id = :user_id)
          {source_clause}
        LIMIT 250
        """
    )
    matches = db.execute(sql, params).all()
    if not matches:
        return []

    score_by_id = {int(row.id): float(row.bm25_score) for row in matches}
    foods = db.scalars(select(Food).where(Food.id.in_(score_by_id.keys()))).all()
    q_lower = cleaned_q.lower()

    def _rank_key(food: Food) -> tuple[int, int, float, int, str]:
        name_lower = food.name.lower()
        source_rank = _SOURCE_RANK.get(food.source, 99)
        if name_lower == q_lower:
            match_tier = 0
        elif name_lower.startswith(q_lower):
            match_tier = 1
        elif q_lower in name_lower:
            match_tier = 2
        else:
            match_tier = 3
        return (
            source_rank,
            match_tier,
            score_by_id.get(food.id, 0.0),
            len(food.name),
            name_lower,
        )

    ranked = sorted(foods, key=_rank_key)
    page = ranked[offset : offset + limit]
    return [FoodSummary.model_validate(f) for f in page]


@router.get("/search", response_model=list[FoodSummary])
def search_foods(
    q: str = Query(default=""),
    source: FoodSource | None = Query(default=None),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[FoodSummary]:
    return _search_foods_impl(db, current_user, q, source, limit, offset)


@router.get("", response_model=list[FoodSummary])
def list_foods(
    q: str = Query(default=""),
    source: FoodSource | None = Query(default=None),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[FoodSummary]:
    return _search_foods_impl(db, current_user, q, source, limit, offset)


@router.get("/{food_id}", response_model=FoodDetail)
def get_food(
    food_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FoodDetail:
    food = _load_food_with_relations(db, food_id)
    if food is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Food not found",
        )
    if food.owner_user_id is not None and food.owner_user_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Food not found",
        )
    return _build_food_detail(db, food)


@router.post("", response_model=FoodDetail, status_code=status.HTTP_201_CREATED)
def create_food(
    payload: FoodCreateInput,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FoodDetail:
    if payload.source not in ALLOWED_USER_CREATE_SOURCES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Source '{payload.source}' is not allowed when creating a food",
        )

    food = Food(
        owner_user_id=current_user.id,
        source=payload.source,
        name=payload.name.strip(),
        brand=payload.brand.strip() if payload.brand else None,
        category=payload.category.strip() if payload.category else None,
        barcode=payload.barcode.strip() if payload.barcode else None,
        basis_unit=payload.basis_unit,
        basis_amount=payload.basis_amount,
        serving_size_g=payload.serving_size_g,
        serving_description=payload.serving_description,
        package_weight_g=payload.package_weight_g,
        servings_per_package=payload.servings_per_package,
        calories_kcal=payload.calories_kcal,
        protein_g=payload.protein_g,
        carbs_g=payload.carbs_g,
        fat_g=payload.fat_g,
        fiber_g=payload.fiber_g,
        sugar_g=payload.sugar_g,
        added_sugar_g=payload.added_sugar_g,
        saturated_fat_g=payload.saturated_fat_g,
        trans_fat_g=payload.trans_fat_g,
        cholesterol_mg=payload.cholesterol_mg,
        sodium_mg=payload.sodium_mg,
        is_archived=False,
    )
    db.add(food)
    db.flush()

    _apply_portions(db, food, payload.portions, auto_defaults=True)
    _apply_micronutrients(db, food, payload.micronutrients)
    sync_food_fts(db, food)
    db.commit()

    created = _load_food_with_relations(db, food.id)
    assert created is not None
    return _build_food_detail(db, created)


@router.put("/{food_id}", response_model=FoodDetail)
def update_food(
    food_id: int,
    payload: FoodUpdateInput,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FoodDetail:
    food = _load_food_with_relations(db, food_id)
    if food is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Food not found",
        )
    if food.owner_user_id is None:
        if not current_user.is_admin:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only administrators can edit shared foods",
            )
    elif food.owner_user_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to edit this food",
        )

    update_data = payload.model_dump(
        exclude_unset=True,
        exclude={"portions", "micronutrients"},
    )
    for field_name, field_value in update_data.items():
        if field_name in ("name", "brand", "category", "barcode") and isinstance(
            field_value, str
        ):
            field_value = field_value.strip() or None
            if field_name == "name" and field_value is None:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Food name must not be empty",
                )
        setattr(food, field_name, field_value)

    if payload.portions is not None:
        food.portions.clear()
        db.flush()
        _apply_portions(db, food, payload.portions, auto_defaults=False)

    if payload.micronutrients is not None:
        food.nutrient_values.clear()
        db.flush()
        _apply_micronutrients(db, food, payload.micronutrients)

    sync_food_fts(db, food)
    db.commit()

    updated = _load_food_with_relations(db, food.id)
    assert updated is not None
    return _build_food_detail(db, updated)


@router.delete("/{food_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_food(
    food_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    food = db.get(Food, food_id)
    if food is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Food not found",
        )
    if food.owner_user_id is None:
        if not current_user.is_admin:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only administrators can archive shared foods",
            )
    elif food.owner_user_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to archive this food",
        )

    food.is_archived = True
    delete_food_fts(db, food.id)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
