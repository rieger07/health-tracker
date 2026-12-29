from __future__ import annotations

import json
from datetime import date, timedelta

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.food import Food, FoodPortion, Nutrient
from app.models.log import FastingSession, FoodLog, WeightLog
from app.models.user import User, UserCarbSettings, UserGoal
from app.routers.goals import (
    build_user_goal_out,
    compute_net_carbs,
    get_or_create_carb_settings,
)
from app.schemas.diary import (
    CopyDayRequest,
    CopyDayResponse,
    DailyDiaryOut,
    DailyKpiPoint,
    DailyMealsOut,
    DailyMicronutrientOut,
    DailySummaryPoint,
    DailyTotalsOut,
    FoodLogCreateIn,
    FoodLogEntry,
    FoodLogUpdateIn,
    KpiMetricSummary,
    MicroTrendItem,
    NutritionStatsOut,
    WeightEntryOut,
    WeightHistoryOut,
    WeightLogCreateIn,
    WeightMovingAvgPoint,
)
from app.services.images import get_food_image_urls_map
from app.services.nutrients import (
    compute_percent_for_dv,
    get_effective_daily_value,
    resolve_user_dri_context,
)
from app.services.recipes import (
    OPTIONAL_MACROS,
    REQUIRED_MACROS,
    get_accessible_food,
    resolve_food_unit,
)

MEAL_SLOTS = ("breakfast", "lunch", "dinner", "snack", "supplement")


def _get_goal_for_date(db: Session, user_id: int, target_date: date) -> UserGoal:
    goal = db.scalar(
        select(UserGoal)
        .where(UserGoal.user_id == user_id, UserGoal.effective_from <= target_date)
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
    if goal is None:
        goal = UserGoal(user_id=user_id, effective_from=target_date)
        db.add(goal)
        db.commit()
        db.refresh(goal)
    return goal


def _snapshot_food_micronutrients(food: Food, basis_factor: float) -> dict[str, float]:
    micros: dict[str, float] = {}
    for fn in food.nutrient_values:
        if fn.nutrient is not None:
            micros[fn.nutrient.key] = float(fn.amount_per_basis) * basis_factor
    return micros


def _parse_micronutrients_json(raw: str | None) -> dict[str, float]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    if not isinstance(parsed, dict):
        return {}
    result: dict[str, float] = {}
    for k, v in parsed.items():
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            result[str(k)] = float(v)
    return result


def serialize_log_entry(
    entry: FoodLog,
    carb_settings: UserCarbSettings | None = None,
    image_url: str | None = None,
) -> FoodLogEntry:
    micros = _parse_micronutrients_json(entry.micronutrients_json)
    if carb_settings is not None:
        net_carbs_g = compute_net_carbs(
            entry.carbs_g,
            entry.fiber_g,
            micros.get("sugar_alcohols"),
            micros.get("allulose"),
            micros.get("fructose"),
            carb_settings,
        )
    else:
        net_carbs_g = float(entry.carbs_g or 0.0)
    return FoodLogEntry(
        id=entry.id,
        log_date=entry.log_date,
        meal_slot=entry.meal_slot,
        food_id=entry.food_id,
        food_name_snapshot=entry.food_name_snapshot,
        image_url=image_url,
        quantity=entry.quantity,
        unit_label=entry.unit_label,
        resolved_grams=entry.resolved_grams,
        basis_factor=entry.basis_factor,
        calories_kcal=entry.calories_kcal,
        protein_g=entry.protein_g,
        carbs_g=entry.carbs_g,
        net_carbs_g=net_carbs_g,
        fat_g=entry.fat_g,
        fiber_g=entry.fiber_g,
        sugar_g=entry.sugar_g,
        added_sugar_g=entry.added_sugar_g,
        saturated_fat_g=entry.saturated_fat_g,
        trans_fat_g=entry.trans_fat_g,
        cholesterol_mg=entry.cholesterol_mg,
        sodium_mg=entry.sodium_mg,
        micronutrients=micros,
        created_at=entry.created_at,
    )


def _apply_food_snapshot(
    log_entry: FoodLog,
    food: Food,
    quantity: float,
    resolved_grams: float | None,
    basis_factor: float,
    unit_label: str,
) -> None:
    log_entry.food_id = food.id
    log_entry.food_name_snapshot = food.name
    log_entry.quantity = quantity
    log_entry.unit_label = unit_label
    log_entry.resolved_grams = resolved_grams
    log_entry.basis_factor = basis_factor

    for field in REQUIRED_MACROS:
        setattr(log_entry, field, float(getattr(food, field) or 0.0) * basis_factor)
    for field in OPTIONAL_MACROS:
        val = getattr(food, field)
        setattr(log_entry, field, (float(val) * basis_factor) if val is not None else None)

    micros = _snapshot_food_micronutrients(food, basis_factor)
    log_entry.micronutrients_json = json.dumps(micros)


def _infer_unit_from_label(db: Session, food_id: int, unit_label: str) -> tuple[str | None, int | None]:
    if " × " in unit_label:
        portion_label = unit_label.split(" × ", 1)[1].strip()
        portion = db.scalar(
            select(FoodPortion).where(
                FoodPortion.food_id == food_id,
                FoodPortion.label == portion_label,
            )
        )
        return "portion", (portion.id if portion is not None else None)

    parts = unit_label.strip().split()
    if len(parts) < 2:
        return None, None
    token = parts[-1].lower()
    if token in ("g", "oz", "lb"):
        return token, None
    if token in ("serving", "servings"):
        return "serving", None
    if token in ("package", "packages"):
        return "package", None
    return None, None


def get_daily_diary(db: Session, user: User, target_date: date) -> DailyDiaryOut:
    logs = list(
        db.scalars(
            select(FoodLog)
            .where(FoodLog.user_id == user.id, FoodLog.log_date == target_date)
            .order_by(FoodLog.created_at.asc(), FoodLog.id.asc())
        )
    )
    goal = _get_goal_for_date(db, user.id, target_date)
    carb_settings = get_or_create_carb_settings(db, user.id)
    food_ids = [entry.food_id for entry in logs if entry.food_id is not None]
    image_urls = get_food_image_urls_map(db, food_ids, user.id)

    meals_map: dict[str, list[FoodLogEntry]] = {slot: [] for slot in MEAL_SLOTS}
    totals_dict: dict[str, float] = {
        field: 0.0 for field in REQUIRED_MACROS + OPTIONAL_MACROS
    }
    micro_sums: dict[str, float] = {}
    micro_counts: dict[str, int] = {}

    total_entries = len(logs)

    for entry in logs:
        serialized = serialize_log_entry(
            entry,
            carb_settings=carb_settings,
            image_url=image_urls.get(entry.food_id) if entry.food_id is not None else None,
        )
        meals_map.setdefault(entry.meal_slot, []).append(serialized)

        for field in REQUIRED_MACROS + OPTIONAL_MACROS:
            val = getattr(entry, field)
            if val is not None:
                totals_dict[field] += float(val)

        for key, amount in serialized.micronutrients.items():
            micro_sums[key] = micro_sums.get(key, 0.0) + amount
            micro_counts[key] = micro_counts.get(key, 0) + 1

    sugar_alcohols_g = micro_sums.get("sugar_alcohols", 0.0)
    allulose_g = micro_sums.get("allulose", 0.0)
    fructose_g = micro_sums.get("fructose", 0.0)
    totals_dict["sugar_alcohols_g"] = sugar_alcohols_g
    totals_dict["allulose_g"] = allulose_g
    totals_dict["fructose_g"] = fructose_g
    totals_dict["net_carbs_g"] = compute_net_carbs(
        totals_dict["carbs_g"],
        totals_dict["fiber_g"],
        sugar_alcohols_g,
        allulose_g,
        fructose_g,
        carb_settings,
    )

    nutrient_map = {n.key: n for n in db.scalars(select(Nutrient))}
    sex, age, dri_basis, dri_label = resolve_user_dri_context(db, user.id)

    micronutrients_out: list[DailyMicronutrientOut] = []
    for key, total_amount in micro_sums.items():
        nutrient = nutrient_map.get(key)
        if nutrient is not None:
            name = nutrient.name
            unit = nutrient.unit
            category = nutrient.category
            effective_dv = get_effective_daily_value(nutrient, sex, age)
            percent_dv = compute_percent_for_dv(total_amount, effective_dv)
        else:
            name = key.replace("_", " ").title()
            unit = "mg"
            category = "other"
            effective_dv = None
            percent_dv = None

        micronutrients_out.append(
            DailyMicronutrientOut(
                key=key,
                name=name,
                unit=unit,
                category=category,
                total_amount=total_amount,
                fda_daily_value=effective_dv,
                percent_dv=percent_dv,
                entry_count=micro_counts[key],
                total_entries=total_entries,
            )
        )

    micronutrients_out.sort(key=lambda m: (m.category, m.name))

    return DailyDiaryOut(
        date=target_date,
        goals=build_user_goal_out(goal, carb_settings),
        totals=DailyTotalsOut(**totals_dict),
        meals=DailyMealsOut(**meals_map),
        micronutrients=micronutrients_out,
        entry_count=total_entries,
        dri_basis=dri_basis,  # type: ignore[arg-type]
        dri_label=dri_label,
    )


def create_food_log(db: Session, user: User, payload: FoodLogCreateIn) -> FoodLogEntry:
    food = get_accessible_food(db, payload.food_id, user, reject_archived=True)
    resolved_grams, basis_factor, unit_label = resolve_food_unit(
        db,
        food,
        payload.quantity,
        payload.unit_type,
        payload.portion_id,
    )

    log_entry = FoodLog(
        user_id=user.id,
        log_date=payload.log_date,
        meal_slot=payload.meal_slot,
        food_id=food.id,
        food_name_snapshot=food.name,
        quantity=payload.quantity,
        unit_label=unit_label,
        resolved_grams=resolved_grams,
        basis_factor=basis_factor,
        calories_kcal=0.0,
        protein_g=0.0,
        carbs_g=0.0,
        fat_g=0.0,
    )
    _apply_food_snapshot(
        log_entry,
        food,
        payload.quantity,
        resolved_grams,
        basis_factor,
        unit_label,
    )

    db.add(log_entry)
    db.commit()
    db.refresh(log_entry)
    carb_settings = get_or_create_carb_settings(db, user.id)
    image_url = (
        get_food_image_urls_map(db, [log_entry.food_id], user.id).get(log_entry.food_id)
        if log_entry.food_id is not None
        else None
    )
    return serialize_log_entry(log_entry, carb_settings=carb_settings, image_url=image_url)


def update_food_log(
    db: Session,
    user: User,
    log_id: int,
    payload: FoodLogUpdateIn,
) -> FoodLogEntry:
    log_entry = db.get(FoodLog, log_id)
    if log_entry is None or log_entry.user_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Log entry not found",
        )

    fields_set = payload.model_fields_set
    if payload.meal_slot is not None:
        log_entry.meal_slot = payload.meal_slot

    recalc_fields = {"quantity", "unit_type", "portion_id"}
    if fields_set & recalc_fields:
        if log_entry.food_id is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot recalculate log entry because the underlying food no longer exists",
            )
        food = get_accessible_food(db, log_entry.food_id, user, reject_archived=False)

        quantity = payload.quantity if payload.quantity is not None else log_entry.quantity
        inferred_unit, inferred_portion_id = _infer_unit_from_label(
            db, food.id, log_entry.unit_label
        )
        unit_type = payload.unit_type if payload.unit_type is not None else inferred_unit
        if unit_type is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="unit_type is required to update this log entry",
            )

        if "portion_id" in fields_set:
            portion_id = payload.portion_id
        elif unit_type == "portion":
            portion_id = inferred_portion_id
        else:
            portion_id = None

        resolved_grams, basis_factor, unit_label = resolve_food_unit(
            db,
            food,
            quantity,
            unit_type,
            portion_id,
        )
        _apply_food_snapshot(
            log_entry,
            food,
            quantity,
            resolved_grams,
            basis_factor,
            unit_label,
        )

    db.commit()
    db.refresh(log_entry)
    carb_settings = get_or_create_carb_settings(db, user.id)
    image_url = (
        get_food_image_urls_map(db, [log_entry.food_id], user.id).get(log_entry.food_id)
        if log_entry.food_id is not None
        else None
    )
    return serialize_log_entry(log_entry, carb_settings=carb_settings, image_url=image_url)


def delete_food_log(db: Session, user: User, log_id: int) -> None:
    log_entry = db.get(FoodLog, log_id)
    if log_entry is None or log_entry.user_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Log entry not found",
        )
    db.delete(log_entry)
    db.commit()


def copy_day_logs(db: Session, user: User, payload: CopyDayRequest) -> CopyDayResponse:
    stmt = select(FoodLog).where(
        FoodLog.user_id == user.id,
        FoodLog.log_date == payload.source_date,
    )
    if payload.meal_slots is not None:
        if not payload.meal_slots:
            return CopyDayResponse(copied_count=0)
        stmt = stmt.where(FoodLog.meal_slot.in_(payload.meal_slots))

    stmt = stmt.order_by(FoodLog.created_at.asc(), FoodLog.id.asc())
    source_logs = list(db.scalars(stmt))

    for src in source_logs:
        clone = FoodLog(
            user_id=user.id,
            log_date=payload.target_date,
            meal_slot=src.meal_slot,
            food_id=src.food_id,
            food_name_snapshot=src.food_name_snapshot,
            quantity=src.quantity,
            unit_label=src.unit_label,
            resolved_grams=src.resolved_grams,
            basis_factor=src.basis_factor,
            calories_kcal=src.calories_kcal,
            protein_g=src.protein_g,
            carbs_g=src.carbs_g,
            fat_g=src.fat_g,
            fiber_g=src.fiber_g,
            sugar_g=src.sugar_g,
            added_sugar_g=src.added_sugar_g,
            saturated_fat_g=src.saturated_fat_g,
            trans_fat_g=src.trans_fat_g,
            cholesterol_mg=src.cholesterol_mg,
            sodium_mg=src.sodium_mg,
            micronutrients_json=src.micronutrients_json,
        )
        db.add(clone)

    db.commit()
    return CopyDayResponse(copied_count=len(source_logs))


def get_logs_summary(db: Session, user: User, days: int) -> list[DailySummaryPoint]:
    start_date = date.today() - timedelta(days=days - 1)
    carb_settings = get_or_create_carb_settings(db, user.id)
    entries = list(
        db.scalars(
            select(FoodLog)
            .where(
                FoodLog.user_id == user.id,
                FoodLog.log_date >= start_date,
            )
            .order_by(FoodLog.log_date.asc(), FoodLog.id.asc())
        )
    )

    by_date: dict[date, dict[str, float]] = {}
    for entry in entries:
        bucket = by_date.setdefault(
            entry.log_date,
            {
                "calories_kcal": 0.0,
                "protein_g": 0.0,
                "carbs_g": 0.0,
                "fat_g": 0.0,
                "fiber_g": 0.0,
                "sugar_g": 0.0,
                "sodium_mg": 0.0,
                "sugar_alcohols_g": 0.0,
                "allulose_g": 0.0,
                "fructose_g": 0.0,
                "entry_count": 0.0,
            },
        )
        bucket["calories_kcal"] += float(entry.calories_kcal or 0.0)
        bucket["protein_g"] += float(entry.protein_g or 0.0)
        bucket["carbs_g"] += float(entry.carbs_g or 0.0)
        bucket["fat_g"] += float(entry.fat_g or 0.0)
        if entry.fiber_g is not None:
            bucket["fiber_g"] += float(entry.fiber_g)
        if entry.sugar_g is not None:
            bucket["sugar_g"] += float(entry.sugar_g)
        if entry.sodium_mg is not None:
            bucket["sodium_mg"] += float(entry.sodium_mg)
        micros = _parse_micronutrients_json(entry.micronutrients_json)
        bucket["sugar_alcohols_g"] += micros.get("sugar_alcohols", 0.0)
        bucket["allulose_g"] += micros.get("allulose", 0.0)
        bucket["fructose_g"] += micros.get("fructose", 0.0)
        bucket["entry_count"] += 1.0

    return [
        DailySummaryPoint(
            date=log_date,
            calories_kcal=bucket["calories_kcal"],
            protein_g=bucket["protein_g"],
            carbs_g=bucket["carbs_g"],
            net_carbs_g=compute_net_carbs(
                bucket["carbs_g"],
                bucket["fiber_g"],
                bucket["sugar_alcohols_g"],
                bucket["allulose_g"],
                bucket["fructose_g"],
                carb_settings,
            ),
            fat_g=bucket["fat_g"],
            fiber_g=bucket["fiber_g"],
            sugar_g=bucket["sugar_g"],
            sodium_mg=bucket["sodium_mg"],
            entry_count=int(bucket["entry_count"]),
        )
        for log_date, bucket in sorted(by_date.items(), key=lambda item: item[0])
    ]


def get_nutrition_stats(
    db: Session,
    user: User,
    days: int = 30,
) -> NutritionStatsOut:
    end_date = date.today()
    start_date = end_date - timedelta(days=days - 1)

    carb_settings = get_or_create_carb_settings(db, user.id)
    carb_mode = carb_settings.carb_mode

    all_goals = list(
        db.scalars(
            select(UserGoal)
            .where(UserGoal.user_id == user.id)
            .order_by(UserGoal.effective_from.asc(), UserGoal.id.asc())
        )
    )
    if not all_goals:
        default_goal = _get_goal_for_date(db, user.id, end_date)
        all_goals = [default_goal]

    def _effective_goal_for(d: date) -> UserGoal:
        chosen: UserGoal | None = None
        for g in all_goals:
            if g.effective_from <= d:
                chosen = g
            else:
                break
        return chosen if chosen is not None else all_goals[0]

    current_goal = _effective_goal_for(end_date)

    entries = list(
        db.scalars(
            select(FoodLog)
            .where(
                FoodLog.user_id == user.id,
                FoodLog.log_date >= start_date,
                FoodLog.log_date <= end_date,
            )
            .order_by(FoodLog.log_date.asc(), FoodLog.id.asc())
        )
    )

    fasting_day_dates: set[date] = {
        d
        for d in db.scalars(
            select(FastingSession.fast_date).where(
                FastingSession.user_id == user.id,
                FastingSession.is_fasting_day.is_(True),
                FastingSession.fast_date.is_not(None),
                FastingSession.fast_date >= start_date,
                FastingSession.fast_date <= end_date,
            )
        ).all()
        if d is not None
    }

    by_date: dict[date, dict[str, float]] = {}
    daily_micros: dict[date, dict[str, float]] = {}

    for entry in entries:
        d = entry.log_date
        bucket = by_date.setdefault(
            d,
            {
                "entry_count": 0.0,
                "calories_kcal": 0.0,
                "protein_g": 0.0,
                "carbs_g": 0.0,
                "fat_g": 0.0,
                "fiber_g": 0.0,
                "sugar_g": 0.0,
                "added_sugar_g": 0.0,
                "saturated_fat_g": 0.0,
                "sodium_mg": 0.0,
                "sugar_alcohols_g": 0.0,
                "allulose_g": 0.0,
                "fructose_g": 0.0,
            },
        )
        bucket["entry_count"] += 1.0
        bucket["calories_kcal"] += float(entry.calories_kcal or 0.0)
        bucket["protein_g"] += float(entry.protein_g or 0.0)
        bucket["carbs_g"] += float(entry.carbs_g or 0.0)
        bucket["fat_g"] += float(entry.fat_g or 0.0)
        if entry.fiber_g is not None:
            bucket["fiber_g"] += float(entry.fiber_g)
        if entry.sugar_g is not None:
            bucket["sugar_g"] += float(entry.sugar_g)
        if entry.added_sugar_g is not None:
            bucket["added_sugar_g"] += float(entry.added_sugar_g)
        if entry.saturated_fat_g is not None:
            bucket["saturated_fat_g"] += float(entry.saturated_fat_g)
        if entry.sodium_mg is not None:
            bucket["sodium_mg"] += float(entry.sodium_mg)

        micros = _parse_micronutrients_json(entry.micronutrients_json)
        bucket["sugar_alcohols_g"] += micros.get("sugar_alcohols", 0.0)
        bucket["allulose_g"] += micros.get("allulose", 0.0)
        bucket["fructose_g"] += micros.get("fructose", 0.0)

        day_micro = daily_micros.setdefault(d, {})
        for k, v in micros.items():
            day_micro[k] = day_micro.get(k, 0.0) + v

    daily_points: list[DailyKpiPoint] = []
    for d in sorted(by_date.keys()):
        b = by_date[d]
        g = _effective_goal_for(d)

        net_carbs = compute_net_carbs(
            b["carbs_g"],
            b["fiber_g"],
            b["sugar_alcohols_g"],
            b["allulose_g"],
            b["fructose_g"],
            carb_settings,
        )
        eff_carbs = net_carbs if carb_mode == "net" else b["carbs_g"]

        g_cal = float(g.calories_kcal or 0.0)
        g_pro = float(g.protein_g or 0.0)
        g_carb = float(g.carbs_g or 0.0)
        g_fat = float(g.fat_g or 0.0)
        g_fib = float(g.fiber_g or 0.0)
        g_sug = float(g.sugar_g or 0.0)
        g_sod = float(g.sodium_mg or 0.0)

        met_cal = g_cal <= 0 or (0.85 * g_cal <= b["calories_kcal"] <= 1.05 * g_cal)
        met_pro = g_pro <= 0 or (b["protein_g"] >= 0.90 * g_pro)
        met_fib = g_fib <= 0 or (b["fiber_g"] >= 0.90 * g_fib)
        met_carb = g_carb <= 0 or (eff_carbs <= 1.05 * g_carb)
        met_fat = g_fat <= 0 or (b["fat_g"] <= 1.05 * g_fat)
        met_sug = g_sug <= 0 or (b["sugar_g"] <= g_sug)
        met_sod = g_sod <= 0 or (b["sodium_mg"] <= g_sod)

        goals_met_count = sum(
            (met_cal, met_pro, met_carb, met_fat, met_fib, met_sug, met_sod)
        )
        overall_score_pct = round((goals_met_count / 7.0) * 100.0, 1)

        daily_points.append(
            DailyKpiPoint(
                date=d,
                entry_count=int(b["entry_count"]),
                calories_kcal=round(b["calories_kcal"], 2),
                protein_g=round(b["protein_g"], 2),
                carbs_g=round(b["carbs_g"], 2),
                net_carbs_g=round(net_carbs, 2),
                fat_g=round(b["fat_g"], 2),
                fiber_g=round(b["fiber_g"], 2),
                sugar_g=round(b["sugar_g"], 2),
                added_sugar_g=round(b["added_sugar_g"], 2),
                saturated_fat_g=round(b["saturated_fat_g"], 2),
                sodium_mg=round(b["sodium_mg"], 2),
                goal_calories_kcal=g_cal,
                goal_protein_g=g_pro,
                goal_carbs_g=g_carb,
                goal_fat_g=g_fat,
                goal_fiber_g=g_fib,
                goal_sugar_g=g_sug,
                goal_sodium_mg=g_sod,
                met_calories=met_cal,
                met_protein=met_pro,
                met_carbs=met_carb,
                met_fat=met_fat,
                met_fiber=met_fib,
                met_sugar=met_sug,
                met_sodium=met_sod,
                goals_met_count=goals_met_count,
                overall_score_pct=overall_score_pct,
                is_fasting_day=(d in fasting_day_dates),
            )
        )

    logged_days = len(daily_points)
    logged_date_set = set(by_date.keys())
    active_streak_dates = logged_date_set | fasting_day_dates

    # Current calendar logging streak ending at today (or yesterday if today has no logs yet).
    if end_date in active_streak_dates:
        cursor = end_date
    elif (end_date - timedelta(days=1)) in active_streak_dates:
        cursor = end_date - timedelta(days=1)
    else:
        cursor = None

    logging_streak_days = 0
    while cursor is not None and cursor >= start_date and cursor in active_streak_dates:
        logging_streak_days += 1
        cursor -= timedelta(days=1)

    # Longest consecutive calendar-day run within [start_date, end_date].
    longest_streak_days = 0
    current_run = 0
    day_cursor = start_date
    while day_cursor <= end_date:
        if day_cursor in active_streak_dates:
            current_run += 1
            if current_run > longest_streak_days:
                longest_streak_days = current_run
        else:
            current_run = 0
        day_cursor += timedelta(days=1)

    scored_points = [p for p in daily_points if not p.is_fasting_day]
    scored_days = len(scored_points)

    overall_adherence_pct = (
        round(sum(p.overall_score_pct for p in scored_points) / scored_days, 1)
        if scored_days > 0
        else 0.0
    )

    def _build_kpi_summary(
        *,
        key: str,
        label: str,
        unit: str,
        direction: str,
        values: list[float],
        met_flags: list[bool],
        goal_val: float,
    ) -> KpiMetricSummary:
        days_met = sum(1 for flag in met_flags if flag)
        daily_avg = round(sum(values) / scored_days, 1) if scored_days > 0 else 0.0
        adherence = round((days_met / scored_days) * 100.0, 1) if scored_days > 0 else 0.0

        streak = 0
        for flag in reversed(met_flags):
            if flag:
                streak += 1
            else:
                break

        trend_pct: float | None = None
        if scored_days >= 4:
            mid = scored_days // 2
            first_avg = sum(values[:mid]) / mid
            second_avg = sum(values[mid:]) / (scored_days - mid)
            if first_avg > 0:
                trend_pct = round(((second_avg - first_avg) / first_avg) * 100.0, 1)

        return KpiMetricSummary(
            key=key,  # type: ignore[arg-type]
            label=label,
            unit=unit,  # type: ignore[arg-type]
            direction=direction,  # type: ignore[arg-type]
            daily_average=daily_avg,
            goal=goal_val,
            days_met=days_met,
            logged_days=scored_days,
            adherence_pct=adherence,
            current_streak=streak,
            trend_pct=trend_pct,
        )

    kpis = [
        _build_kpi_summary(
            key="calories",
            label="Calories",
            unit="kcal",
            direction="range",
            values=[p.calories_kcal for p in scored_points],
            met_flags=[p.met_calories for p in scored_points],
            goal_val=float(current_goal.calories_kcal or 0.0),
        ),
        _build_kpi_summary(
            key="protein",
            label="Protein",
            unit="g",
            direction="minimum",
            values=[p.protein_g for p in scored_points],
            met_flags=[p.met_protein for p in scored_points],
            goal_val=float(current_goal.protein_g or 0.0),
        ),
        _build_kpi_summary(
            key="carbs",
            label="Net Carbs" if carb_mode == "net" else "Carbs",
            unit="g",
            direction="limit",
            values=[
                p.net_carbs_g if carb_mode == "net" else p.carbs_g
                for p in scored_points
            ],
            met_flags=[p.met_carbs for p in scored_points],
            goal_val=float(current_goal.carbs_g or 0.0),
        ),
        _build_kpi_summary(
            key="fat",
            label="Fat",
            unit="g",
            direction="limit",
            values=[p.fat_g for p in scored_points],
            met_flags=[p.met_fat for p in scored_points],
            goal_val=float(current_goal.fat_g or 0.0),
        ),
        _build_kpi_summary(
            key="fiber",
            label="Fiber",
            unit="g",
            direction="minimum",
            values=[p.fiber_g for p in scored_points],
            met_flags=[p.met_fiber for p in scored_points],
            goal_val=float(current_goal.fiber_g or 0.0),
        ),
        _build_kpi_summary(
            key="sugar",
            label="Sugar",
            unit="g",
            direction="limit",
            values=[p.sugar_g for p in scored_points],
            met_flags=[p.met_sugar for p in scored_points],
            goal_val=float(current_goal.sugar_g or 0.0),
        ),
        _build_kpi_summary(
            key="sodium",
            label="Sodium",
            unit="mg",
            direction="limit",
            values=[p.sodium_mg for p in scored_points],
            met_flags=[p.met_sodium for p in scored_points],
            goal_val=float(current_goal.sodium_mg or 0.0),
        ),
    ]

    sex, age, dri_basis, dri_label = resolve_user_dri_context(db, user.id)
    micro_averages: list[MicroTrendItem] = []
    if logged_days > 0:
        canonical_nutrients = list(db.scalars(select(Nutrient)))
        seen_keys: set[str] = set()
        for dm in daily_micros.values():
            seen_keys.update(dm.keys())

        for nutrient in canonical_nutrients:
            if nutrient.key not in seen_keys:
                continue
            effective_dv = get_effective_daily_value(nutrient, sex, age)
            if effective_dv is None or effective_dv <= 0:
                continue
            total_amount = sum(
                daily_micros.get(d, {}).get(nutrient.key, 0.0) for d in by_date
            )
            days_hit_80pct = sum(
                1
                for d in by_date
                if daily_micros.get(d, {}).get(nutrient.key, 0.0) >= 0.8 * effective_dv
            )
            avg_daily_amount = round(total_amount / logged_days, 2)
            avg_percent_dv = compute_percent_for_dv(avg_daily_amount, effective_dv)
            micro_averages.append(
                MicroTrendItem(
                    key=nutrient.key,
                    name=nutrient.name,
                    unit=nutrient.unit,
                    category=nutrient.category,
                    avg_daily_amount=avg_daily_amount,
                    fda_daily_value=effective_dv,
                    avg_percent_dv=avg_percent_dv,
                    days_hit_80pct=days_hit_80pct,
                    logged_days=logged_days,
                )
            )
        micro_averages.sort(
            key=lambda m: (
                m.avg_percent_dv if m.avg_percent_dv is not None else 0.0,
                m.name,
            )
        )

    return NutritionStatsOut(
        days=days,
        start_date=start_date,
        end_date=end_date,
        logged_days=logged_days,
        logging_streak_days=logging_streak_days,
        longest_streak_days=longest_streak_days,
        fasting_days_count=len(fasting_day_dates),
        overall_adherence_pct=overall_adherence_pct,
        carb_mode=carb_mode,  # type: ignore[arg-type]
        goals=build_user_goal_out(current_goal, carb_settings),
        kpis=kpis,
        daily=daily_points,
        micronutrient_averages=micro_averages,
        dri_basis=dri_basis,  # type: ignore[arg-type]
        dri_label=dri_label,
    )


def get_weight_history(db: Session, user: User, days: int) -> WeightHistoryOut:
    start_date = date.today() - timedelta(days=days - 1)
    window_start = start_date - timedelta(days=6)

    all_entries = list(
        db.scalars(
            select(WeightLog)
            .where(
                WeightLog.user_id == user.id,
                WeightLog.log_date >= window_start,
            )
            .order_by(WeightLog.log_date.asc())
        )
    )

    visible_entries = [e for e in all_entries if e.log_date >= start_date]

    moving_avg_points: list[WeightMovingAvgPoint] = []
    for entry in visible_entries:
        cutoff = entry.log_date - timedelta(days=6)
        window = [e.weight_kg for e in all_entries if cutoff <= e.log_date <= entry.log_date]
        avg = sum(window) / len(window)
        moving_avg_points.append(
            WeightMovingAvgPoint(
                log_date=entry.log_date,
                avg_weight_kg=round(avg, 4),
            )
        )

    return WeightHistoryOut(
        entries=[WeightEntryOut.model_validate(e) for e in visible_entries],
        moving_avg_7d=moving_avg_points,
    )


def upsert_weight_entry(
    db: Session,
    user: User,
    payload: WeightLogCreateIn,
) -> WeightEntryOut:
    entry = db.scalar(
        select(WeightLog).where(
            WeightLog.user_id == user.id,
            WeightLog.log_date == payload.log_date,
        )
    )
    if entry is None:
        entry = WeightLog(
            user_id=user.id,
            log_date=payload.log_date,
            weight_kg=payload.weight_kg,
            note=payload.note,
        )
        db.add(entry)
    else:
        entry.weight_kg = payload.weight_kg
        entry.note = payload.note

    db.commit()
    db.refresh(entry)
    return WeightEntryOut.model_validate(entry)


def delete_weight_entry(db: Session, user: User, log_id: int) -> None:
    entry = db.get(WeightLog, log_id)
    if entry is None or entry.user_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Weight entry not found",
        )
    db.delete(entry)
    db.commit()
