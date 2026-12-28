from __future__ import annotations

import json
import math
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.log import WeightLog
from app.models.user import UserBodyProfile, UserGoal, utcnow
from app.schemas.profile import (
    DEFAULT_VISIBLE_METRICS,
    BodyProfileOut,
    BodyProfileUpdate,
    ComputedBodyMetrics,
)

KG_TO_LB = 2.2046226218

ACTIVITY_MULTIPLIERS: dict[str, float] = {
    "sedentary": 1.2,
    "light": 1.375,
    "moderate": 1.55,
    "active": 1.725,
    "very_active": 1.9,
}

_NULLABLE_MEASUREMENT_FIELDS = (
    "height_cm",
    "birth_year",
    "goal_weight_kg",
    "waist_cm",
    "neck_cm",
    "hip_cm",
)


def parse_visible_metrics(raw_json: str | None) -> dict[str, bool]:
    merged = dict(DEFAULT_VISIBLE_METRICS)
    if not raw_json:
        return merged
    try:
        parsed = json.loads(raw_json)
    except (TypeError, ValueError):
        return merged
    if not isinstance(parsed, dict):
        return merged
    for key, value in parsed.items():
        if key in DEFAULT_VISIBLE_METRICS and isinstance(value, bool):
            merged[key] = value
    return merged


def get_or_create_body_profile(db: Session, user_id: int) -> UserBodyProfile:
    profile = db.scalar(
        select(UserBodyProfile).where(UserBodyProfile.user_id == user_id)
    )
    if profile is None:
        profile = UserBodyProfile(user_id=user_id)
        db.add(profile)
        db.commit()
        db.refresh(profile)
    return profile


def _get_latest_weight(db: Session, user_id: int) -> WeightLog | None:
    return db.scalar(
        select(WeightLog)
        .where(WeightLog.user_id == user_id)
        .order_by(WeightLog.log_date.desc(), WeightLog.id.desc())
        .limit(1)
    )


def _get_active_goal(db: Session, user_id: int) -> UserGoal | None:
    today = date.today()
    goal = db.scalar(
        select(UserGoal)
        .where(UserGoal.user_id == user_id, UserGoal.effective_from <= today)
        .order_by(UserGoal.effective_from.desc(), UserGoal.id.desc())
        .limit(1)
    )
    if goal is None:
        goal = db.scalar(
            select(UserGoal)
            .where(UserGoal.user_id == user_id)
            .order_by(UserGoal.effective_from.desc(), UserGoal.id.desc())
            .limit(1)
        )
    return goal


def _bmi_category(bmi: float) -> str:
    if bmi < 18.5:
        return "Underweight"
    if bmi < 25.0:
        return "Normal"
    if bmi < 30.0:
        return "Overweight"
    return "Obese"


def _whtr_category(whtr: float) -> str:
    if whtr < 0.40:
        return "Underweight"
    if whtr < 0.50:
        return "Healthy"
    if whtr < 0.60:
        return "Increased risk"
    return "High risk"


def compute_body_metrics(
    db: Session,
    profile: UserBodyProfile,
) -> ComputedBodyMetrics:
    latest_weight = _get_latest_weight(db, profile.user_id)
    latest_weight_kg = float(latest_weight.weight_kg) if latest_weight else None
    latest_weight_date = latest_weight.log_date if latest_weight else None
    goal = _get_active_goal(db, profile.user_id)

    bmi: float | None = None
    bmi_category: str | None = None
    if latest_weight_kg is not None and profile.height_cm and profile.height_cm > 0:
        height_m = profile.height_cm / 100.0
        bmi = round(latest_weight_kg / (height_m * height_m), 1)
        bmi_category = _bmi_category(bmi)

    bmr_kcal: float | None = None
    bmr_note: str | None = None
    if (
        latest_weight_kg is not None
        and profile.height_cm is not None
        and profile.birth_year is not None
    ):
        age = max(0, date.today().year - profile.birth_year)
        base = 10.0 * latest_weight_kg + 6.25 * profile.height_cm - 5.0 * age
        if profile.sex == "male":
            offset = 5.0
        elif profile.sex == "female":
            offset = -161.0
        else:
            offset = -78.0
            bmr_note = "Neutral estimate (sex not set)"
        bmr_kcal = round(base + offset, 0)

    tdee_kcal: float | None = None
    calorie_goal_vs_tdee: float | None = None
    if bmr_kcal is not None:
        multiplier = ACTIVITY_MULTIPLIERS.get(profile.activity_level, 1.55)
        tdee_kcal = round(bmr_kcal * multiplier, 0)
        if goal is not None:
            calorie_goal_vs_tdee = round(float(goal.calories_kcal) - tdee_kcal, 0)

    goal_weight_delta_kg: float | None = None
    if latest_weight_kg is not None and profile.goal_weight_kg is not None:
        goal_weight_delta_kg = round(latest_weight_kg - profile.goal_weight_kg, 2)

    waist_to_height_ratio: float | None = None
    whtr_category: str | None = None
    if profile.waist_cm is not None and profile.height_cm and profile.height_cm > 0:
        waist_to_height_ratio = round(profile.waist_cm / profile.height_cm, 2)
        whtr_category = _whtr_category(waist_to_height_ratio)

    body_fat_pct: float | None = None
    lean_mass_kg: float | None = None
    if (
        profile.height_cm is not None
        and profile.height_cm > 0
        and profile.waist_cm is not None
        and profile.neck_cm is not None
    ):
        raw_bf: float | None = None
        if profile.sex == "male":
            diff = profile.waist_cm - profile.neck_cm
            if diff > 0:
                denom = (
                    1.0324
                    - 0.19077 * math.log10(diff)
                    + 0.15456 * math.log10(profile.height_cm)
                )
                if denom > 0:
                    raw_bf = 495.0 / denom - 450.0
        elif profile.sex == "female" and profile.hip_cm is not None:
            diff = profile.waist_cm + profile.hip_cm - profile.neck_cm
            if diff > 0:
                denom = (
                    1.29579
                    - 0.35004 * math.log10(diff)
                    + 0.22100 * math.log10(profile.height_cm)
                )
                if denom > 0:
                    raw_bf = 495.0 / denom - 450.0

        if raw_bf is not None:
            body_fat_pct = round(max(3.0, min(65.0, raw_bf)), 1)
            if latest_weight_kg is not None:
                lean_mass_kg = round(
                    latest_weight_kg * (1.0 - body_fat_pct / 100.0), 2
                )

    protein_goal_g_per_kg: float | None = None
    protein_goal_g_per_lb: float | None = None
    if latest_weight_kg is not None and latest_weight_kg > 0 and goal is not None:
        protein_goal_g_per_kg = round(float(goal.protein_g) / latest_weight_kg, 2)
        protein_goal_g_per_lb = round(
            float(goal.protein_g) / (latest_weight_kg * KG_TO_LB), 2
        )

    return ComputedBodyMetrics(
        latest_weight_kg=latest_weight_kg,
        latest_weight_date=latest_weight_date,
        bmi=bmi,
        bmi_category=bmi_category,
        bmr_kcal=bmr_kcal,
        bmr_note=bmr_note,
        tdee_kcal=tdee_kcal,
        calorie_goal_vs_tdee=calorie_goal_vs_tdee,
        goal_weight_delta_kg=goal_weight_delta_kg,
        waist_to_height_ratio=waist_to_height_ratio,
        whtr_category=whtr_category,
        body_fat_pct=body_fat_pct,
        lean_mass_kg=lean_mass_kg,
        protein_goal_g_per_kg=protein_goal_g_per_kg,
        protein_goal_g_per_lb=protein_goal_g_per_lb,
    )


def build_body_profile_out(db: Session, profile: UserBodyProfile) -> BodyProfileOut:
    return BodyProfileOut(
        height_cm=profile.height_cm,
        birth_year=profile.birth_year,
        sex=profile.sex,  # type: ignore[arg-type]
        activity_level=profile.activity_level,  # type: ignore[arg-type]
        goal_weight_kg=profile.goal_weight_kg,
        waist_cm=profile.waist_cm,
        neck_cm=profile.neck_cm,
        hip_cm=profile.hip_cm,
        visible_metrics=parse_visible_metrics(profile.visible_metrics_json),
        updated_at=profile.updated_at,
        computed=compute_body_metrics(db, profile),
    )


def update_body_profile(
    db: Session,
    user_id: int,
    payload: BodyProfileUpdate,
) -> UserBodyProfile:
    profile = get_or_create_body_profile(db, user_id)
    fields_set = payload.model_fields_set

    for field_name in _NULLABLE_MEASUREMENT_FIELDS:
        if field_name in fields_set:
            setattr(profile, field_name, getattr(payload, field_name))

    if "sex" in fields_set and payload.sex is not None:
        profile.sex = payload.sex
    if "activity_level" in fields_set and payload.activity_level is not None:
        profile.activity_level = payload.activity_level

    if "visible_metrics" in fields_set and payload.visible_metrics is not None:
        current = parse_visible_metrics(profile.visible_metrics_json)
        for key, value in payload.visible_metrics.items():
            if key in DEFAULT_VISIBLE_METRICS and isinstance(value, bool):
                current[key] = value
        profile.visible_metrics_json = json.dumps(current)

    profile.updated_at = utcnow()
    db.add(profile)
    db.commit()
    db.refresh(profile)
    return profile
