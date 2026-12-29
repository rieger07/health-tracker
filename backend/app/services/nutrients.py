from __future__ import annotations

import json
from datetime import date
from functools import lru_cache
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.food import Nutrient
from app.models.user import UserBodyProfile

DRI_BRACKETS = ("14_18", "19_30", "31_50", "51_70", "71_plus")


def _bracket_map(
    b_14_18: float,
    b_19_30: float,
    b_31_50: float,
    b_51_70: float,
    b_71_plus: float,
) -> dict[str, float]:
    return {
        "14_18": b_14_18,
        "19_30": b_19_30,
        "31_50": b_31_50,
        "51_70": b_51_70,
        "71_plus": b_71_plus,
    }


def _same_all(val: float) -> dict[str, float]:
    return _bracket_map(val, val, val, val, val)


# Age/sex-specific NIH Dietary Reference Intakes (2019 NASEM AI for potassium).
NIH_DRI_TABLE: dict[str, dict[str, dict[str, float]]] = {
    "vitamin_a": {"male": _same_all(900.0), "female": _same_all(700.0)},
    "vitamin_c": {
        "male": _bracket_map(75.0, 90.0, 90.0, 90.0, 90.0),
        "female": _bracket_map(65.0, 75.0, 75.0, 75.0, 75.0),
    },
    "vitamin_d": {
        "male": _bracket_map(15.0, 15.0, 15.0, 15.0, 20.0),
        "female": _bracket_map(15.0, 15.0, 15.0, 15.0, 20.0),
    },
    "vitamin_e": {"male": _same_all(15.0), "female": _same_all(15.0)},
    "vitamin_k": {
        "male": _bracket_map(75.0, 120.0, 120.0, 120.0, 120.0),
        "female": _bracket_map(75.0, 90.0, 90.0, 90.0, 90.0),
    },
    "thiamin": {
        "male": _same_all(1.2),
        "female": _bracket_map(1.0, 1.1, 1.1, 1.1, 1.1),
    },
    "riboflavin": {
        "male": _same_all(1.3),
        "female": _bracket_map(1.0, 1.1, 1.1, 1.1, 1.1),
    },
    "niacin": {"male": _same_all(16.0), "female": _same_all(14.0)},
    "pantothenic_acid": {"male": _same_all(5.0), "female": _same_all(5.0)},
    "vitamin_b6": {
        "male": _bracket_map(1.3, 1.3, 1.3, 1.7, 1.7),
        "female": _bracket_map(1.2, 1.3, 1.3, 1.5, 1.5),
    },
    "biotin": {
        "male": _bracket_map(25.0, 30.0, 30.0, 30.0, 30.0),
        "female": _bracket_map(25.0, 30.0, 30.0, 30.0, 30.0),
    },
    "folate": {"male": _same_all(400.0), "female": _same_all(400.0)},
    "vitamin_b12": {"male": _same_all(2.4), "female": _same_all(2.4)},
    "choline": {
        "male": _same_all(550.0),
        "female": _bracket_map(400.0, 425.0, 425.0, 425.0, 425.0),
    },
    "calcium": {
        "male": _bracket_map(1300.0, 1000.0, 1000.0, 1000.0, 1200.0),
        "female": _bracket_map(1300.0, 1000.0, 1000.0, 1200.0, 1200.0),
    },
    "iron": {
        "male": _bracket_map(11.0, 8.0, 8.0, 8.0, 8.0),
        "female": _bracket_map(15.0, 18.0, 18.0, 8.0, 8.0),
    },
    "potassium": {
        "male": _bracket_map(3000.0, 3400.0, 3400.0, 3400.0, 3400.0),
        "female": _bracket_map(2300.0, 2600.0, 2600.0, 2600.0, 2600.0),
    },
    "magnesium": {
        "male": _bracket_map(410.0, 400.0, 420.0, 420.0, 420.0),
        "female": _bracket_map(360.0, 310.0, 320.0, 320.0, 320.0),
    },
    "phosphorus": {
        "male": _bracket_map(1250.0, 700.0, 700.0, 700.0, 700.0),
        "female": _bracket_map(1250.0, 700.0, 700.0, 700.0, 700.0),
    },
    "zinc": {
        "male": _same_all(11.0),
        "female": _bracket_map(9.0, 8.0, 8.0, 8.0, 8.0),
    },
    "copper": {
        "male": _bracket_map(0.89, 0.9, 0.9, 0.9, 0.9),
        "female": _bracket_map(0.89, 0.9, 0.9, 0.9, 0.9),
    },
    "manganese": {
        "male": _bracket_map(2.2, 2.3, 2.3, 2.3, 2.3),
        "female": _bracket_map(1.6, 1.8, 1.8, 1.8, 1.8),
    },
    "selenium": {"male": _same_all(55.0), "female": _same_all(55.0)},
    "iodine": {"male": _same_all(150.0), "female": _same_all(150.0)},
    "chromium": {
        "male": _bracket_map(35.0, 35.0, 35.0, 30.0, 30.0),
        "female": _bracket_map(24.0, 25.0, 25.0, 20.0, 20.0),
    },
    "molybdenum": {
        "male": _bracket_map(43.0, 45.0, 45.0, 45.0, 45.0),
        "female": _bracket_map(43.0, 45.0, 45.0, 45.0, 45.0),
    },
    "chloride": {
        "male": _bracket_map(2300.0, 2300.0, 2300.0, 2000.0, 1800.0),
        "female": _bracket_map(2300.0, 2300.0, 2300.0, 2000.0, 1800.0),
    },
    "omega_3_ala": {"male": _same_all(1.6), "female": _same_all(1.1)},
    "omega_6": {
        "male": _bracket_map(16.0, 17.0, 17.0, 14.0, 14.0),
        "female": _bracket_map(11.0, 12.0, 12.0, 11.0, 11.0),
    },
}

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


def age_to_dri_bracket(age: int | None) -> str:
    """Map an integer age to an NIH DRI bracket key, defaulting None to '31_50'."""
    if age is None:
        return "31_50"
    if age <= 18:
        return "14_18"
    if age <= 30:
        return "19_30"
    if age <= 50:
        return "31_50"
    if age <= 70:
        return "51_70"
    return "71_plus"


def resolve_user_dri_context(
    db: Session,
    user_id: int,
) -> tuple[str, int | None, str, str]:
    """Read-only lookup returning (sex, age, dri_basis, dri_label) for a user."""
    profile = db.scalar(
        select(UserBodyProfile).where(UserBodyProfile.user_id == user_id)
    )
    if profile is not None and profile.sex in ("male", "female"):
        sex = profile.sex
        age: int | None = None
        if profile.birth_year is not None:
            age = max(0, date.today().year - int(profile.birth_year))
        sex_label = "Male" if sex == "male" else "Female"
        dri_label = (
            f"NIH DRI ({sex_label}, {age})"
            if age is not None
            else f"NIH DRI ({sex_label})"
        )
        return (sex, age, "nih_dri", dri_label)
    return ("unspecified", None, "fda_dv", "FDA Daily Values")


def get_effective_daily_value(
    nutrient: Nutrient,
    sex: str,
    age: int | None,
) -> float | None:
    """Return NIH DRI target for known sex (or FDA Daily Value fallback)."""
    if sex in ("male", "female"):
        entry = NIH_DRI_TABLE.get(nutrient.key)
        if entry is not None:
            return float(entry[sex][age_to_dri_bracket(age)])
    return nutrient.fda_daily_value


def compute_percent_for_dv(amount: float, daily_value: float | None) -> float | None:
    """Compute percentage of a supplied daily value target, or None if unavailable."""
    if daily_value is None or daily_value <= 0:
        return None
    return round((float(amount) / float(daily_value)) * 100.0, 1)
