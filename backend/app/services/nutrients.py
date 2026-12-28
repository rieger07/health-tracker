from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.food import Nutrient

CANONICAL_NUTRIENTS_PATH = (
    Path(__file__).resolve().parent.parent / "data" / "canonical_nutrients.json"
)

_UNIT_TO_GRAMS = {
    "g": 1.0,
    "mg": 1e-3,
    "ug": 1e-6,
    "µg": 1e-6,
    "μg": 1e-6,
    "mcg": 1e-6,
}


def normalize_unit(unit: str | None) -> str:
    if not unit:
        return ""
    cleaned = unit.strip().lower()
    if cleaned in ("ug", "µg", "μg", "mcg"):
        return "ug"
    if cleaned in ("mg", "milligram", "milligrams"):
        return "mg"
    if cleaned in ("g", "gram", "grams"):
        return "g"
    if cleaned in ("kcal", "cal"):
        return "kcal"
    if cleaned == "kj":
        return "kj"
    if cleaned == "iu":
        return "iu"
    return cleaned


def convert_amount_unit(amount: float, from_unit: str, to_unit: str) -> float | None:
    src = normalize_unit(from_unit)
    dst = normalize_unit(to_unit)
    if src == dst:
        return amount
    if src in _UNIT_TO_GRAMS and dst in _UNIT_TO_GRAMS:
        return amount * (_UNIT_TO_GRAMS[src] / _UNIT_TO_GRAMS[dst])
    if src == "kj" and dst == "kcal":
        return amount / 4.184
    return None


@lru_cache(maxsize=1)
def load_canonical_nutrients() -> tuple[dict, ...]:
    raw = json.loads(CANONICAL_NUTRIENTS_PATH.read_text(encoding="utf-8"))
    return tuple(raw)


def seed_canonical_nutrients(db: Session) -> int:
    """Seed canonical micronutrients/lipids idempotently. Returns newly inserted count."""
    catalog = load_canonical_nutrients()
    existing = {
        n.key: n for n in db.scalars(select(Nutrient)).all()
    }
    inserted = 0
    for item in catalog:
        key = item["key"]
        current = existing.get(key)
        if current is None:
            db.add(
                Nutrient(
                    key=key,
                    name=item["name"],
                    unit=item["unit"],
                    category=item["category"],
                    usda_nutrient_id=item.get("usda_nutrient_id"),
                    off_key=item.get("off_key"),
                    fda_daily_value=item.get("fda_daily_value"),
                )
            )
            inserted += 1
        else:
            current.name = item["name"]
            current.unit = item["unit"]
            current.category = item["category"]
            current.usda_nutrient_id = item.get("usda_nutrient_id")
            current.off_key = item.get("off_key")
            current.fda_daily_value = item.get("fda_daily_value")
    db.commit()
    return inserted


def get_nutrient_map_by_key(db: Session) -> dict[str, Nutrient]:
    return {n.key: n for n in db.scalars(select(Nutrient)).all()}


def get_nutrient_map_by_usda_id(db: Session) -> dict[int, Nutrient]:
    return {
        n.usda_nutrient_id: n
        for n in db.scalars(select(Nutrient)).all()
        if n.usda_nutrient_id is not None
    }


def dv_to_amount(nutrient_key: str, percent_dv: float) -> tuple[float, str] | None:
    """Convert an FDA % Daily Value into (amount, unit) using canonical_nutrients.json."""
    for item in load_canonical_nutrients():
        if item["key"] == nutrient_key:
            dv = item.get("fda_daily_value")
            if dv is None:
                return None
            return (round(float(dv) * float(percent_dv) / 100.0, 6), item["unit"])
    return None


def compute_percent_dv(nutrient: Nutrient, amount: float) -> float | None:
    """Compute FDA % Daily Value for a nutrient amount, or None if no DV exists."""
    dv = nutrient.fda_daily_value
    if dv is None or dv <= 0:
        return None
    return round((float(amount) / float(dv)) * 100.0, 1)
