from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.goals import UserGoalOut

MealSlot = Literal["breakfast", "lunch", "dinner", "snack", "supplement"]
UnitType = Literal["g", "oz", "lb", "portion", "serving", "package"]


class FoodLogCreateIn(BaseModel):
    log_date: date
    meal_slot: MealSlot
    food_id: int
    quantity: float = Field(gt=0)
    unit_type: UnitType
    portion_id: int | None = None


class FoodLogUpdateIn(BaseModel):
    meal_slot: MealSlot | None = None
    quantity: float | None = Field(default=None, gt=0)
    unit_type: UnitType | None = None
    portion_id: int | None = None


class FoodLogEntry(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    log_date: date
    meal_slot: str
    food_id: int | None = None
    food_name_snapshot: str
    image_url: str | None = None
    quantity: float
    unit_label: str
    resolved_grams: float | None = None
    basis_factor: float
    calories_kcal: float
    protein_g: float
    carbs_g: float
    net_carbs_g: float = 0.0
    fat_g: float
    fiber_g: float | None = None
    sugar_g: float | None = None
    added_sugar_g: float | None = None
    saturated_fat_g: float | None = None
    trans_fat_g: float | None = None
    cholesterol_mg: float | None = None
    sodium_mg: float | None = None
    micronutrients: dict[str, float]
    created_at: datetime


class DailyTotalsOut(BaseModel):
    calories_kcal: float
    protein_g: float
    carbs_g: float
    net_carbs_g: float = 0.0
    sugar_alcohols_g: float = 0.0
    allulose_g: float = 0.0
    fructose_g: float = 0.0
    fat_g: float
    fiber_g: float
    sugar_g: float
    added_sugar_g: float
    saturated_fat_g: float
    trans_fat_g: float
    cholesterol_mg: float
    sodium_mg: float


class DailyMealsOut(BaseModel):
    breakfast: list[FoodLogEntry]
    lunch: list[FoodLogEntry]
    dinner: list[FoodLogEntry]
    snack: list[FoodLogEntry]
    supplement: list[FoodLogEntry]


class DailyMicronutrientOut(BaseModel):
    key: str
    name: str
    unit: str
    category: str
    total_amount: float
    fda_daily_value: float | None = None
    percent_dv: float | None = None
    entry_count: int
    total_entries: int


class DailyDiaryOut(BaseModel):
    date: date
    goals: UserGoalOut
    totals: DailyTotalsOut
    meals: DailyMealsOut
    micronutrients: list[DailyMicronutrientOut]
    entry_count: int
    dri_basis: Literal["nih_dri", "fda_dv"] = "fda_dv"
    dri_label: str = "FDA Daily Values"


class CopyDayRequest(BaseModel):
    source_date: date
    target_date: date
    meal_slots: list[MealSlot] | None = None


class CopyDayResponse(BaseModel):
    copied_count: int


class DailySummaryPoint(BaseModel):
    date: date
    calories_kcal: float
    protein_g: float
    carbs_g: float
    net_carbs_g: float = 0.0
    fat_g: float
    fiber_g: float
    sugar_g: float = 0.0
    sodium_mg: float = 0.0
    entry_count: int


KpiDirection = Literal["range", "minimum", "limit"]
KpiKey = Literal["calories", "protein", "carbs", "fat", "fiber", "sugar", "sodium"]


class KpiMetricSummary(BaseModel):
    key: KpiKey
    label: str
    unit: Literal["kcal", "g", "mg"]
    direction: KpiDirection
    daily_average: float
    goal: float
    days_met: int
    logged_days: int
    adherence_pct: float
    current_streak: int
    trend_pct: float | None = None


class DailyKpiPoint(BaseModel):
    date: date
    entry_count: int
    calories_kcal: float
    protein_g: float
    carbs_g: float
    net_carbs_g: float
    fat_g: float
    fiber_g: float
    sugar_g: float
    added_sugar_g: float
    saturated_fat_g: float
    sodium_mg: float
    goal_calories_kcal: float
    goal_protein_g: float
    goal_carbs_g: float
    goal_fat_g: float
    goal_fiber_g: float
    goal_sugar_g: float
    goal_sodium_mg: float
    met_calories: bool
    met_protein: bool
    met_carbs: bool
    met_fat: bool
    met_fiber: bool
    met_sugar: bool
    met_sodium: bool
    goals_met_count: int
    overall_score_pct: float
    is_fasting_day: bool = False


class MicroTrendItem(BaseModel):
    key: str
    name: str
    unit: str
    category: str
    avg_daily_amount: float
    fda_daily_value: float | None = None
    avg_percent_dv: float | None = None
    days_hit_80pct: int
    logged_days: int


class NutritionStatsOut(BaseModel):
    days: int
    start_date: date
    end_date: date
    logged_days: int
    logging_streak_days: int
    longest_streak_days: int
    fasting_days_count: int = 0
    overall_adherence_pct: float
    carb_mode: Literal["total", "net"]
    goals: UserGoalOut
    kpis: list[KpiMetricSummary]
    daily: list[DailyKpiPoint]
    micronutrient_averages: list[MicroTrendItem]
    dri_basis: Literal["nih_dri", "fda_dv"] = "fda_dv"
    dri_label: str = "FDA Daily Values"


class WeightLogCreateIn(BaseModel):
    log_date: date
    weight_kg: float = Field(gt=0)
    note: str | None = None


class WeightEntryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    log_date: date
    weight_kg: float
    note: str | None = None


class WeightMovingAvgPoint(BaseModel):
    log_date: date
    avg_weight_kg: float


class WeightTrajectoryPoint(BaseModel):
    log_date: date
    predicted_weight_kg: float | None = None
    projected_actual_kg: float | None = None
    projected_planned_kg: float | None = None


class WeightPredictionOut(BaseModel):
    confidence: Literal["insufficient", "low", "medium", "high"]
    span_days: int
    weight_entries_count: int
    calorie_logged_days: int
    start_trend_weight_kg: float | None = None
    current_trend_weight_kg: float | None = None
    observed_change_kg: float | None = None
    predicted_change_kg: float | None = None
    actual_rate_kg_per_week: float | None = None
    actual_rate_kg_per_month: float | None = None
    predicted_rate_kg_per_week: float | None = None
    predicted_rate_kg_per_month: float | None = None
    planned_rate_kg_per_week: float | None = None
    planned_rate_kg_per_month: float | None = None
    avg_daily_intake_kcal: float | None = None
    formula_tdee_kcal: float | None = None
    observed_tdee_kcal: float | None = None
    tdee_variance_kcal: float | None = None
    projected_months_to_goal: float | None = None
    projected_goal_date: date | None = None
    planned_goal_date: date | None = None
    behavior_status: Literal["insufficient_data", "ahead", "on_track", "slower", "opposite"]
    behavior_summary: str
    predicted_basis: Literal["calories", "plan", "none"]
    trajectory: list[WeightTrajectoryPoint]


class WeightHistoryOut(BaseModel):
    entries: list[WeightEntryOut]
    moving_avg_7d: list[WeightMovingAvgPoint]
    prediction: WeightPredictionOut
