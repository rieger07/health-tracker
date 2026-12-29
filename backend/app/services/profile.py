from __future__ import annotations

import json
import math
from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.log import WeightLog
from app.models.user import UserBodyProfile, UserGoal, UserGoalPlan, utcnow
from app.schemas.profile import (
    DEFAULT_VISIBLE_METRICS,
    BodyProfileOut,
    BodyProfileUpdate,
    ComputedBodyMetrics,
    GoalPlanOut,
    RecommendedGoalTargets,
)

KG_TO_LB = 2.2046226218
KCAL_PER_LB = 3500.0
KCAL_PER_KG = KCAL_PER_LB * KG_TO_LB
DAYS_PER_MONTH = 30.0
MIN_CALORIES_BY_SEX: dict[str, float] = {
    "female": 1200.0,
    "male": 1500.0,
    "unspecified": 1350.0,
}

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


def get_or_create_goal_plan(db: Session, user_id: int) -> UserGoalPlan:
    plan = db.scalar(
        select(UserGoalPlan).where(UserGoalPlan.user_id == user_id)
    )
    if plan is None:
        plan = UserGoalPlan(user_id=user_id)
        db.add(plan)
        db.commit()
        db.refresh(plan)
    return plan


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


def _compute_balanced_macros(
    target_calories: float,
    ref_weight_kg: float,
) -> tuple[float, float, float]:
    protein_kcal = max(
        0.20 * target_calories,
        min(0.35 * target_calories, ref_weight_kg * 1.6 * 4.0),
    )
    protein_g = round(protein_kcal / 4.0, 0)
    fat_g = round((0.28 * target_calories) / 9.0, 0)
    carbs_g = max(
        0.0, round((target_calories - protein_g * 4.0 - fat_g * 9.0) / 4.0, 0)
    )
    return protein_g, carbs_g, fat_g


def compute_recommended_goals(
    db: Session,
    profile: UserBodyProfile,
    plan: UserGoalPlan,
    computed: ComputedBodyMetrics,
) -> RecommendedGoalTargets:
    missing_inputs: list[str] = []
    if computed.latest_weight_kg is None:
        missing_inputs.append("weight")
    if profile.height_cm is None:
        missing_inputs.append("height")
    if profile.birth_year is None:
        missing_inputs.append("birth_year")

    if missing_inputs or computed.tdee_kcal is None:
        return RecommendedGoalTargets(
            available=False,
            missing_inputs=missing_inputs,
            tdee_kcal=computed.tdee_kcal,
        )

    tdee_kcal = float(computed.tdee_kcal)
    latest_weight_kg = float(computed.latest_weight_kg)  # type: ignore[arg-type]

    effective_pace_kg = (
        0.0
        if plan.goal_type == "maintain"
        else max(0.0, float(plan.pace_kg_per_month))
    )
    raw_delta = (effective_pace_kg * KCAL_PER_KG) / DAYS_PER_MONTH
    if plan.goal_type == "lose":
        signed_delta = -raw_delta
    elif plan.goal_type == "gain":
        signed_delta = raw_delta
    else:
        signed_delta = 0.0
    daily_delta = round(signed_delta, 0)

    floor = MIN_CALORIES_BY_SEX.get(profile.sex, 1350.0)
    calorie_floor_applied = False
    warning: str | None = None
    if tdee_kcal + daily_delta < floor:
        target_calories = floor
        calorie_floor_applied = True
        warning = (
            f"Clamped to safe minimum of {int(floor):,} kcal/day. "
            "Consider a slower pace."
        )
    else:
        target_calories = max(
            floor, round((tdee_kcal + daily_delta) / 10.0) * 10.0
        )
        if plan.goal_type == "lose" and -daily_delta > 1000.0:
            warning = (
                "Aggressive deficit (> 1,000 kcal/day). "
                "Consider a slower pace."
            )
        elif plan.goal_type == "gain" and daily_delta > 750.0:
            warning = (
                "Aggressive surplus (> 750 kcal/day). "
                "Consider a slower pace."
            )

    if (
        plan.goal_type == "lose"
        and profile.goal_weight_kg is not None
        and profile.goal_weight_kg < latest_weight_kg
    ):
        ref_weight_kg = float(profile.goal_weight_kg)
    else:
        ref_weight_kg = latest_weight_kg

    preset = plan.macro_preset
    if preset == "high_protein":
        protein_kcal = max(
            0.25 * target_calories,
            min(0.42 * target_calories, ref_weight_kg * 2.0 * 4.0),
        )
        protein_g = round(protein_kcal / 4.0, 0)
        fat_g = round((0.25 * target_calories) / 9.0, 0)
        carbs_g = max(
            0.0,
            round((target_calories - protein_g * 4.0 - fat_g * 9.0) / 4.0, 0),
        )
    elif preset == "low_carb":
        protein_kcal = max(
            0.25 * target_calories,
            min(0.40 * target_calories, ref_weight_kg * 1.8 * 4.0),
        )
        protein_g = round(protein_kcal / 4.0, 0)
        carbs_g = round(min((0.15 * target_calories) / 4.0, 100.0), 0)
        fat_g = max(
            0.0,
            round((target_calories - protein_g * 4.0 - carbs_g * 4.0) / 9.0, 0),
        )
    elif preset == "custom":
        active_goal = _get_active_goal(db, profile.user_id)
        if active_goal is not None:
            p_kcal = max(0.0, float(active_goal.protein_g) * 4.0)
            c_kcal = max(0.0, float(active_goal.carbs_g) * 4.0)
            f_kcal = max(0.0, float(active_goal.fat_g) * 9.0)
            ratio_sum = p_kcal + c_kcal + f_kcal
        else:
            p_kcal = c_kcal = f_kcal = ratio_sum = 0.0

        if ratio_sum > 0:
            protein_g = round((target_calories * (p_kcal / ratio_sum)) / 4.0, 0)
            fat_g = round((target_calories * (f_kcal / ratio_sum)) / 9.0, 0)
            carbs_g = max(
                0.0,
                round((target_calories - protein_g * 4.0 - fat_g * 9.0) / 4.0, 0),
            )
        else:
            protein_g, carbs_g, fat_g = _compute_balanced_macros(
                target_calories, ref_weight_kg
            )
    else:
        protein_g, carbs_g, fat_g = _compute_balanced_macros(
            target_calories, ref_weight_kg
        )

    fiber_g = round(max(20.0, (target_calories / 1000.0) * 14.0), 0)

    estimated_months_to_goal: float | None = None
    estimated_goal_date: date | None = None
    if profile.goal_weight_kg is not None and effective_pace_kg > 0:
        distance_kg: float | None = None
        if plan.goal_type == "lose" and profile.goal_weight_kg < latest_weight_kg:
            distance_kg = latest_weight_kg - float(profile.goal_weight_kg)
        elif plan.goal_type == "gain" and profile.goal_weight_kg > latest_weight_kg:
            distance_kg = float(profile.goal_weight_kg) - latest_weight_kg

        if distance_kg is not None and distance_kg > 0:
            months = distance_kg / effective_pace_kg
            estimated_months_to_goal = round(months, 1)
            if months <= 120:
                estimated_goal_date = date.today() + timedelta(
                    days=int(round(months * DAYS_PER_MONTH))
                )

    return RecommendedGoalTargets(
        available=True,
        missing_inputs=[],
        tdee_kcal=tdee_kcal,
        daily_calorie_delta=daily_delta,
        calories_kcal=target_calories,
        protein_g=protein_g,
        carbs_g=carbs_g,
        fat_g=fat_g,
        fiber_g=fiber_g,
        calorie_floor_applied=calorie_floor_applied,
        warning=warning,
        estimated_months_to_goal=estimated_months_to_goal,
        estimated_goal_date=estimated_goal_date,
    )


def apply_recommended_goals_for_user(db: Session, user_id: int) -> UserGoal:
    profile = get_or_create_body_profile(db, user_id)
    plan = get_or_create_goal_plan(db, user_id)
    computed = compute_body_metrics(db, profile)
    recommended = compute_recommended_goals(db, profile, plan, computed)
    if not recommended.available:
        missing = ", ".join(recommended.missing_inputs)
        raise ValueError(
            f"Cannot apply recommended goals; missing required inputs: {missing}"
        )

    latest_goal = _get_active_goal(db, user_id)
    sugar_g = float(latest_goal.sugar_g) if latest_goal is not None else 50.0
    sodium_mg = float(latest_goal.sodium_mg) if latest_goal is not None else 2300.0

    today = date.today()
    goal = db.scalar(
        select(UserGoal).where(
            UserGoal.user_id == user_id,
            UserGoal.effective_from == today,
        )
    )
    if goal is None:
        goal = UserGoal(user_id=user_id, effective_from=today)
        db.add(goal)

    goal.calories_kcal = float(recommended.calories_kcal)  # type: ignore[arg-type]
    goal.protein_g = float(recommended.protein_g)  # type: ignore[arg-type]
    goal.carbs_g = float(recommended.carbs_g)  # type: ignore[arg-type]
    goal.fat_g = float(recommended.fat_g)  # type: ignore[arg-type]
    goal.fiber_g = float(recommended.fiber_g)  # type: ignore[arg-type]
    goal.sugar_g = sugar_g
    goal.sodium_mg = sodium_mg

    db.commit()
    db.refresh(goal)
    return goal


def sync_goals_if_auto_enabled(db: Session, user_id: int) -> bool:
    plan = db.scalar(
        select(UserGoalPlan).where(UserGoalPlan.user_id == user_id)
    )
    if plan is None or not plan.auto_sync_goals:
        return False
    try:
        apply_recommended_goals_for_user(db, user_id)
    except ValueError:
        return False
    return True


def build_body_profile_out(db: Session, profile: UserBodyProfile) -> BodyProfileOut:
    plan = get_or_create_goal_plan(db, profile.user_id)
    computed = compute_body_metrics(db, profile)
    recommended = compute_recommended_goals(db, profile, plan, computed)
    goal_plan_out = GoalPlanOut(
        goal_type=plan.goal_type,  # type: ignore[arg-type]
        pace_kg_per_month=float(plan.pace_kg_per_month),
        pace_lb_per_month=round(float(plan.pace_kg_per_month) * KG_TO_LB, 2),
        macro_preset=plan.macro_preset,  # type: ignore[arg-type]
        auto_sync_goals=bool(plan.auto_sync_goals),
        recommended=recommended,
    )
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
        computed=computed,
        goal_plan=goal_plan_out,
    )


def update_body_profile(
    db: Session,
    user_id: int,
    payload: BodyProfileUpdate,
) -> UserBodyProfile:
    profile = get_or_create_body_profile(db, user_id)
    plan = get_or_create_goal_plan(db, user_id)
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

    if "goal_type" in fields_set and payload.goal_type is not None:
        plan.goal_type = payload.goal_type
    if "pace_kg_per_month" in fields_set and payload.pace_kg_per_month is not None:
        plan.pace_kg_per_month = float(payload.pace_kg_per_month)
    if "macro_preset" in fields_set and payload.macro_preset is not None:
        plan.macro_preset = payload.macro_preset
    if "auto_sync_goals" in fields_set and payload.auto_sync_goals is not None:
        plan.auto_sync_goals = bool(payload.auto_sync_goals)

    profile.updated_at = utcnow()
    plan.updated_at = utcnow()
    db.add(profile)
    db.add(plan)
    db.commit()
    db.refresh(profile)
    db.refresh(plan)

    sync_goals_if_auto_enabled(db, user_id)
    db.refresh(profile)
    return profile
