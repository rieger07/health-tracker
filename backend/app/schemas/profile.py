from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field

SexOption = Literal["male", "female", "unspecified"]
ActivityLevel = Literal["sedentary", "light", "moderate", "active", "very_active"]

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
    lean_mass_kg: float | None = None
    protein_goal_g_per_kg: float | None = None
    protein_goal_g_per_lb: float | None = None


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
