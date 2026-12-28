from __future__ import annotations

import logging
import math
import re
from typing import Any

import httpx
from sqlalchemy import case, or_, select
from sqlalchemy.orm import Session, joinedload, selectinload

from app.database import sync_food_fts
from app.models.food import Food, FoodNutrient, FoodPortion, Nutrient
from app.models.recipe import Recipe
from app.schemas.scanner import FoodDetail, FoodPortionOut, NutrientAmountOut
from app.services.images import get_food_image_urls_map
from app.services.sharing import get_owner_names_map, get_shared_owner_ids

logger = logging.getLogger(__name__)

OFF_PRODUCT_URL = "https://world.openfoodfacts.org/api/v2/product/{code}.json"
OFF_TIMEOUT_SECONDS = 10.0

_UNIT_TO_GRAMS: dict[str, float] = {
    "g": 1.0,
    "gr": 1.0,
    "gram": 1.0,
    "grams": 1.0,
    "kg": 1000.0,
    "kilogram": 1000.0,
    "kilograms": 1000.0,
    "oz": 28.3495,
    "ounce": 28.3495,
    "ounces": 28.3495,
    "lb": 453.592,
    "lbs": 453.592,
    "pound": 453.592,
    "pounds": 453.592,
    "ml": 1.0,
    "l": 1000.0,
    "liter": 1000.0,
    "liters": 1000.0,
    "litre": 1000.0,
    "litres": 1000.0,
    "cl": 10.0,
    "dl": 100.0,
    "mg": 0.001,
}

_GRAMS_TO_TARGET_UNIT: dict[str, float] = {
    "g": 1.0,
    "mg": 1000.0,
    "ug": 1_000_000.0,
}

_NON_MASS_OFF_UNITS = {"%", "iu", "ui", "kcal", "kj", "cal"}

_MULTIPACK_RE = re.compile(
    r"(\d+(?:[.,]\d+)?)\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*"
    r"(kg|kilograms?|grams?|gr|g|ounces?|oz|lbs?|pounds?|liters?|litres?|ml|cl|dl|l|mg)\b",
    re.IGNORECASE,
)

_SINGLE_WEIGHT_RE = re.compile(
    r"(\d+(?:[.,]\d+)?)\s*"
    r"(kg|kilograms?|grams?|gr|g|ounces?|oz|lbs?|pounds?|liters?|litres?|ml|cl|dl|l|mg)\b",
    re.IGNORECASE,
)


VALID_BARCODE_LENGTHS = frozenset({8, 12, 13, 14})


def normalize_barcode(raw: str) -> str:
    return re.sub(r"\D+", "", raw or "")


def normalize_barcode_candidates(raw: str) -> list[str]:
    digits = normalize_barcode(raw)
    if len(digits) not in VALID_BARCODE_LENGTHS:
        return []

    candidates = [digits]
    if len(digits) == 12:
        candidates.append(f"0{digits}")
    elif len(digits) == 13 and digits.startswith("0"):
        candidates.append(digits[1:])
    return candidates


def _to_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        result = float(value)
    elif isinstance(value, str):
        cleaned = value.strip()
        if not cleaned:
            return None
        if "," in cleaned and "." not in cleaned:
            cleaned = cleaned.replace(",", ".")
        try:
            result = float(cleaned)
        except ValueError:
            return None
    else:
        return None
    if not math.isfinite(result):
        return None
    return result


def _normalize_unit(raw_unit: Any) -> str | None:
    if not isinstance(raw_unit, str):
        return None
    unit = raw_unit.strip().lower()
    if not unit:
        return None
    aliases = {
        "µg": "ug",
        "μg": "ug",
        "mcg": "ug",
        "microgram": "ug",
        "micrograms": "ug",
        "milligram": "mg",
        "milligrams": "mg",
        "gram": "g",
        "grams": "g",
        "gr": "g",
        "cal": "kcal",
        "kilocalorie": "kcal",
        "kilocalories": "kcal",
        "kilojoule": "kj",
        "kilojoules": "kj",
    }
    return aliases.get(unit, unit)


def _format_number(value: float) -> str:
    if value.is_integer():
        return str(int(value))
    return f"{value:.1f}".rstrip("0").rstrip(".")


def _parse_weight_g(text: str | None) -> float | None:
    if not text or not isinstance(text, str):
        return None

    multi_match = _MULTIPACK_RE.search(text)
    if multi_match:
        count = _to_float(multi_match.group(1))
        amount = _to_float(multi_match.group(2))
        unit = multi_match.group(3).lower()
        factor = _UNIT_TO_GRAMS.get(unit)
        if count and amount and factor and count > 0 and amount > 0:
            return round(count * amount * factor, 3)

    single_match = _SINGLE_WEIGHT_RE.search(text)
    if single_match:
        amount = _to_float(single_match.group(1))
        unit = single_match.group(2).lower()
        factor = _UNIT_TO_GRAMS.get(unit)
        if amount and factor and amount > 0:
            return round(amount * factor, 3)

    return None


def _quantity_with_unit_to_g(quantity: Any, unit: Any) -> float | None:
    value = _to_float(quantity)
    if value is None or value <= 0:
        return None
    norm_unit = _normalize_unit(unit)
    if norm_unit is None:
        return round(value, 3)
    factor = _UNIT_TO_GRAMS.get(norm_unit)
    if factor is None:
        return None
    return round(value * factor, 3)


def _extract_serving_and_package(
    product: dict[str, Any],
) -> tuple[float | None, str | None, float | None, float | None]:
    raw_serving_size = product.get("serving_size")
    serving_desc = (
        raw_serving_size.strip()[:255]
        if isinstance(raw_serving_size, str) and raw_serving_size.strip()
        else None
    )

    serving_size_g = _quantity_with_unit_to_g(
        product.get("serving_quantity"),
        product.get("serving_quantity_unit"),
    )
    if serving_size_g is None:
        serving_size_g = _parse_weight_g(serving_desc)

    if serving_desc is None and serving_size_g is not None:
        serving_desc = f"{_format_number(serving_size_g)} g"

    package_weight_g = _quantity_with_unit_to_g(
        product.get("product_quantity"),
        product.get("product_quantity_unit"),
    )
    if package_weight_g is None:
        raw_quantity = product.get("quantity")
        if isinstance(raw_quantity, str):
            package_weight_g = _parse_weight_g(raw_quantity)

    servings_per_package: float | None = None
    if package_weight_g is not None and serving_size_g is not None and serving_size_g > 0:
        servings_per_package = round(package_weight_g / serving_size_g, 2)

    return serving_size_g, serving_desc, package_weight_g, servings_per_package


def _extract_category(product: dict[str, Any]) -> str | None:
    tags = product.get("categories_tags")
    if isinstance(tags, list):
        for tag in tags:
            if isinstance(tag, str) and tag.strip():
                cleaned = tag.strip()
                if ":" in cleaned:
                    cleaned = cleaned.split(":", 1)[1]
                cleaned = cleaned.replace("-", " ").strip()
                if cleaned:
                    return cleaned.title()[:128]

    raw_categories = product.get("categories")
    if isinstance(raw_categories, str) and raw_categories.strip():
        first = raw_categories.split(",", 1)[0].strip()
        if first:
            return first[:128]
    return None


def _extract_brand(product: dict[str, Any]) -> str | None:
    brands = product.get("brands")
    if isinstance(brands, str) and brands.strip():
        return brands.strip()[:255]
    return None


def _extract_name(product: dict[str, Any], barcode: str) -> str:
    for field in ("product_name", "product_name_en", "generic_name", "generic_name_en"):
        value = product.get(field)
        if isinstance(value, str) and value.strip():
            return value.strip()[:255]
    return f"Product {barcode}"


def _extract_calories_kcal(nutriments: dict[str, Any]) -> float:
    kcal = _to_float(nutriments.get("energy-kcal_100g"))
    if kcal is not None and kcal >= 0:
        return round(kcal, 2)

    energy = _to_float(nutriments.get("energy_100g"))
    if energy is not None and energy >= 0:
        unit = _normalize_unit(nutriments.get("energy_unit"))
        if unit == "kcal":
            return round(energy, 2)
        return round(energy / 4.184, 2)

    energy_kj = _to_float(nutriments.get("energy-kj_100g"))
    if energy_kj is not None and energy_kj >= 0:
        return round(energy_kj / 4.184, 2)

    return 0.0


def _extract_mass_value(
    nutriments: dict[str, Any],
    base_key: str,
    target_unit: str,
) -> float | None:
    raw_value = _to_float(nutriments.get(f"{base_key}_100g"))
    if raw_value is None or raw_value < 0:
        return None

    raw_unit = _normalize_unit(nutriments.get(f"{base_key}_unit"))
    if raw_unit in _NON_MASS_OFF_UNITS:
        return None

    factor = _GRAMS_TO_TARGET_UNIT.get(target_unit)
    if factor is None:
        return None

    # Open Food Facts normalizes *_100g values to grams regardless of *_unit display hints.
    return round(raw_value * factor, 4)


def _load_food_with_relations(db: Session, food_id: int) -> Food:
    stmt = (
        select(Food)
        .options(
            selectinload(Food.portions),
            selectinload(Food.nutrient_values).joinedload(FoodNutrient.nutrient),
        )
        .where(Food.id == food_id)
    )
    return db.execute(stmt).unique().scalar_one()


def lookup_local_barcode(db: Session, raw_barcode: str, user_id: int) -> Food | None:
    candidates = normalize_barcode_candidates(raw_barcode)
    if not candidates:
        return None

    shared_owner_ids = get_shared_owner_ids(db, user_id)
    owner_filters = [Food.owner_user_id == user_id, Food.owner_user_id.is_(None)]
    priority_whens = [(Food.owner_user_id == user_id, 0)]
    if shared_owner_ids:
        owner_filters.append(Food.owner_user_id.in_(shared_owner_ids))
        priority_whens.append((Food.owner_user_id.in_(shared_owner_ids), 1))

    owner_priority = case(*priority_whens, else_=2)
    exact_rank = case((Food.barcode == candidates[0], 0), else_=1)

    stmt = (
        select(Food)
        .options(
            selectinload(Food.portions),
            selectinload(Food.nutrient_values).joinedload(FoodNutrient.nutrient),
        )
        .where(
            Food.is_archived.is_(False),
            or_(*owner_filters),
            Food.barcode.in_(candidates),
        )
        .order_by(owner_priority, Food.updated_at.desc(), exact_rank, Food.id.desc())
        .limit(1)
    )
    return db.execute(stmt).unique().scalar_one_or_none()


def fetch_open_food_facts(code: str, user_agent: str) -> dict[str, Any] | None:
    url = OFF_PRODUCT_URL.format(code=code)
    headers = {"User-Agent": user_agent}
    try:
        response = httpx.get(url, headers=headers, timeout=OFF_TIMEOUT_SECONDS)
    except httpx.HTTPError as exc:
        logger.warning("Open Food Facts request failed for %s: %s", code, exc)
        return None

    if response.status_code != 200:
        logger.info("Open Food Facts returned HTTP %s for %s", response.status_code, code)
        return None

    try:
        payload = response.json()
    except ValueError as exc:
        logger.warning("Invalid JSON from Open Food Facts for %s: %s", code, exc)
        return None

    if not isinstance(payload, dict) or payload.get("status") != 1:
        return None

    product = payload.get("product")
    if not isinstance(product, dict):
        return None
    return product


def parse_and_cache_off_product(
    db: Session,
    product: dict[str, Any],
    queried_barcode: str,
) -> Food:
    product_code = normalize_barcode(str(product.get("code") or ""))
    stored_barcode = product_code or normalize_barcode(queried_barcode)

    nutriments = product.get("nutriments")
    if not isinstance(nutriments, dict):
        nutriments = {}

    serving_size_g, serving_desc, package_weight_g, servings_per_package = (
        _extract_serving_and_package(product)
    )

    sodium_mg = _extract_mass_value(nutriments, "sodium", "mg")
    if sodium_mg is None:
        salt_g = _extract_mass_value(nutriments, "salt", "g")
        if salt_g is not None:
            sodium_mg = round(salt_g * 400.0, 4)

    food = Food(
        owner_user_id=None,
        source="open_food_facts",
        name=_extract_name(product, stored_barcode),
        brand=_extract_brand(product),
        category=_extract_category(product),
        barcode=stored_barcode,
        basis_unit="g",
        basis_amount=100.0,
        serving_size_g=serving_size_g,
        serving_description=serving_desc,
        package_weight_g=package_weight_g,
        servings_per_package=servings_per_package,
        calories_kcal=_extract_calories_kcal(nutriments),
        protein_g=_extract_mass_value(nutriments, "proteins", "g") or 0.0,
        carbs_g=_extract_mass_value(nutriments, "carbohydrates", "g") or 0.0,
        fat_g=_extract_mass_value(nutriments, "fat", "g") or 0.0,
        fiber_g=_extract_mass_value(nutriments, "fiber", "g"),
        sugar_g=_extract_mass_value(nutriments, "sugars", "g"),
        added_sugar_g=_extract_mass_value(nutriments, "added-sugars", "g"),
        saturated_fat_g=_extract_mass_value(nutriments, "saturated-fat", "g"),
        trans_fat_g=_extract_mass_value(nutriments, "trans-fat", "g"),
        cholesterol_mg=_extract_mass_value(nutriments, "cholesterol", "mg"),
        sodium_mg=sodium_mg,
        is_archived=False,
    )
    db.add(food)
    db.flush()

    if serving_size_g is not None and serving_size_g > 0:
        serving_label = serving_desc or f"1 serving ({_format_number(serving_size_g)} g)"
        db.add(
            FoodPortion(
                food_id=food.id,
                label=serving_label,
                gram_weight=serving_size_g,
                serving_multiplier=1.0,
                is_default=True,
            )
        )

    if package_weight_g is not None and package_weight_g > 0:
        package_multiplier = (
            round(package_weight_g / serving_size_g, 2)
            if serving_size_g is not None and serving_size_g > 0
            else None
        )
        db.add(
            FoodPortion(
                food_id=food.id,
                label=f"1 package ({_format_number(package_weight_g)} g)",
                gram_weight=package_weight_g,
                serving_multiplier=package_multiplier,
                is_default=serving_size_g is None,
            )
        )

    nutrients = db.scalars(
        select(Nutrient).where(Nutrient.off_key.is_not(None))
    ).all()
    for nutrient in nutrients:
        off_key = (nutrient.off_key or "").strip()
        if not off_key:
            continue
        base_key = off_key[:-5] if off_key.endswith("_100g") else off_key
        amount = _extract_mass_value(nutriments, base_key, nutrient.unit)
        if amount is not None and amount >= 0:
            db.add(
                FoodNutrient(
                    food_id=food.id,
                    nutrient_id=nutrient.id,
                    amount_per_basis=amount,
                )
            )

    sync_food_fts(db, food)
    db.commit()
    return _load_food_with_relations(db, food.id)


def lookup_barcode(
    db: Session,
    raw_barcode: str,
    user_id: int,
    user_agent: str,
) -> tuple[Food | None, str, str | None]:
    candidates = normalize_barcode_candidates(raw_barcode)
    if not candidates:
        return None, "", None

    normalized = candidates[0]
    local_food = lookup_local_barcode(db, normalized, user_id)
    if local_food is not None:
        # Preserve viewer context for router serialization when called without viewer_user_id.
        local_food._viewer_user_id = user_id  # type: ignore[attr-defined]
        return local_food, normalized, local_food.source

    for candidate in candidates:
        product = fetch_open_food_facts(candidate, user_agent)
        if product is not None:
            cached_food = parse_and_cache_off_product(db, product, candidate)
            cached_food._viewer_user_id = user_id  # type: ignore[attr-defined]
            return cached_food, normalized, cached_food.source

    return None, normalized, None


def serialize_food_detail(
    db: Session,
    food: Food,
    viewer_user_id: int | None = None,
) -> FoodDetail:
    try:
        from app.services.nutrients import compute_percent_dv
    except ImportError:
        compute_percent_dv = None

    effective_viewer_id = (
        viewer_user_id
        if viewer_user_id is not None
        else getattr(food, "_viewer_user_id", None)
    )
    owner_name: str | None = None
    if food.owner_user_id is not None and food.owner_user_id != effective_viewer_id:
        owner_name = get_owner_names_map(db, [food.owner_user_id]).get(
            food.owner_user_id
        )

    image_url: str | None = None
    if effective_viewer_id is not None:
        image_url = get_food_image_urls_map(db, [food.id], effective_viewer_id).get(
            food.id
        )

    recipe_id = db.scalar(select(Recipe.id).where(Recipe.food_id == food.id))

    portions = [
        FoodPortionOut(
            id=portion.id,
            label=portion.label,
            gram_weight=portion.gram_weight,
            serving_multiplier=portion.serving_multiplier,
            is_default=portion.is_default,
        )
        for portion in sorted(food.portions, key=lambda p: (not p.is_default, p.id))
    ]

    micronutrients: list[NutrientAmountOut] = []
    for entry in sorted(
        food.nutrient_values,
        key=lambda fn: (fn.nutrient.category, fn.nutrient.name),
    ):
        nutrient = entry.nutrient
        amount = float(entry.amount_per_basis)
        if compute_percent_dv is not None:
            percent_dv = compute_percent_dv(nutrient, amount)
        elif nutrient.fda_daily_value and nutrient.fda_daily_value > 0:
            percent_dv = round((amount / nutrient.fda_daily_value) * 100.0, 1)
        else:
            percent_dv = None

        micronutrients.append(
            NutrientAmountOut(
                key=nutrient.key,
                name=nutrient.name,
                unit=nutrient.unit,
                category=nutrient.category,
                amount=amount,
                fda_daily_value=nutrient.fda_daily_value,
                percent_dv=percent_dv,
            )
        )

    return FoodDetail(
        id=food.id,
        owner_user_id=food.owner_user_id,
        owner_name=owner_name,
        source=food.source,
        name=food.name,
        brand=food.brand,
        category=food.category,
        barcode=food.barcode,
        basis_unit=food.basis_unit,
        basis_amount=food.basis_amount,
        serving_size_g=food.serving_size_g,
        serving_description=food.serving_description,
        package_weight_g=food.package_weight_g,
        servings_per_package=food.servings_per_package,
        calories_kcal=food.calories_kcal,
        protein_g=food.protein_g,
        carbs_g=food.carbs_g,
        fat_g=food.fat_g,
        fiber_g=food.fiber_g,
        sugar_g=food.sugar_g,
        added_sugar_g=food.added_sugar_g,
        saturated_fat_g=food.saturated_fat_g,
        trans_fat_g=food.trans_fat_g,
        cholesterol_mg=food.cholesterol_mg,
        sodium_mg=food.sodium_mg,
        is_archived=food.is_archived,
        image_url=image_url,
        portions=portions,
        micronutrients=micronutrients,
        recipe_id=recipe_id,
    )
