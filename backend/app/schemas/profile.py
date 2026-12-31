from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field

SexOption = Literal["male", "female", "unspecified"]
ActivityLevel = Literal["sedentary", "light", "moderate", "active", "very_active"]
GoalType = Literal["lose", "maintain", "gain"]
MacroPreset = Literal["balanced", "high_protein", "low_carb", "custom"]
BodyFatSource = Literal["us_navy", "manual"]

DEFAULT_VISIBLE_METRICS: dict[str, bool] = {
    "bmi": True,
    "bmr": True,
    "tdee": True,
    "goal_weight": True,
    "whtr": True,
    "body_fat": True,
    "protein_per_weight": True,
    "calories": True,
    "protein": True,
    "carbs": True,
    "fat": True,
    "fiber": True,
    "sugar": True,
    "sodium": True,
    "fasting": True,
}


class BodyProfileUpdate(BaseModel):
    height_cm: float | None = Field(default=None, ge=50, le=300)
    birth_year: int | None = Field(default=None, ge=1900, le=2025)
    sex: SexOption | None = None
    activity_level: ActivityLevel | None = None
    goal_weight_kg: float | None = Field(default=None, ge=20, le=500)
    waist_cm: float | None = Field(default=None, ge=30, le=300)
    neck_cm: float | None = Field(default=None, ge=15, le=100)
    hip_cm: float | None = Field(default=None, ge=40, le=300)
    visible_metrics: dict[str, bool] | None = None
    goal_type: GoalType | None = None
    pace_kg_per_month: float | None = Field(default=None, ge=0, le=10)
    macro_preset: MacroPreset | None = None
    auto_sync_goals: bool | None = None


class ComputedBodyMetrics(BaseModel):
    latest_weight_kg: float | None = None
    latest_weight_date: date | None = None
    bmi: float | None = None
    bmi_category: str | None = None
    bmr_kcal: float | None = None
    bmr_note: str | None = None
    tdee_kcal: float | None = None
    calorie_goal_vs_tdee: float | None = None
    goal_weight_delta_kg: float | None = None
    waist_to_height_ratio: float | None = None
    whtr_category: str | None = None
    body_fat_pct: float | None = None
    body_fat_source: BodyFatSource | None = None
    lean_mass_kg: float | None = None
    protein_goal_g_per_kg: float | None = None
    protein_goal_g_per_lb: float | None = None


class RecommendedGoalTargets(BaseModel):
    available: bool
    missing_inputs: list[str]
    tdee_kcal: float | None = None
    daily_calorie_delta: float | None = None
    calories_kcal: float | None = None
    protein_g: float | None = None
    carbs_g: float | None = None
    fat_g: float | None = None
    fiber_g: float | None = None
    calorie_floor_applied: bool = False
    warning: str | None = None
    estimated_months_to_goal: float | None = None
    estimated_goal_date: date | None = None


class GoalPlanOut(BaseModel):
    goal_type: GoalType
    pace_kg_per_month: float
    pace_lb_per_month: float
    macro_preset: MacroPreset
    auto_sync_goals: bool
    recommended: RecommendedGoalTargets


class BodyProfileOut(BaseModel):
    height_cm: float | None
    birth_year: int | None
    sex: SexOption
    activity_level: ActivityLevel
    goal_weight_kg: float | None
    waist_cm: float | None
    neck_cm: float | None
    hip_cm: float | None
    visible_metrics: dict[str, bool]
    updated_at: datetime
    computed: ComputedBodyMetrics
    goal_plan: GoalPlanOut


class BodyMeasurementCreateIn(BaseModel):
    log_date: date
    waist_cm: float | None = Field(default=None, ge=30, le=300)
    neck_cm: float | None = Field(default=None, ge=15, le=100)
    hip_cm: float | None = Field(default=None, ge=40, le=300)
    body_fat_pct: float | None = Field(default=None, ge=3, le=65)
    note: str | None = None


class BodyMeasurementOut(BaseModel):
    id: int | None = None
    log_date: date
    waist_cm: float | None = None
    neck_cm: float | None = None
    hip_cm: float | None = None
    body_fat_pct: float | None = None
    body_fat_source: BodyFatSource | None = None
    waist_to_height_ratio: float | None = None
    lean_mass_kg: float | None = None
    note: str | None = None


class BmiTrendPoint(BaseModel):
    log_date: date
    weight_kg: float
    bmi: float
    avg_7d_bmi: float
    bmi_category: str


class TrendSummaryOut(BaseModel):
    current: float | None = None
    start: float | None = None
    delta: float | None = None
    count: int = 0


class BodyTrendsOut(BaseModel):
    days: int
    height_cm: float | None = None
    goal_bmi: float | None = None
    bmi_points: list[BmiTrendPoint]
    bmi_summary: TrendSummaryOut
    body_fat_points: list[BodyMeasurementOut]
    body_fat_summary: TrendSummaryOut
    latest_measurement: BodyMeasurementOut | None = None
