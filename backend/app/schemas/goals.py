from __future__ import annotations

from datetime import date

from pydantic import BaseModel, ConfigDict, Field


class UserGoalUpsert(BaseModel):
    effective_from: date | None = None
    calories_kcal: float = Field(default=2000.0, gt=0)
    protein_g: float = Field(default=150.0, ge=0)
    carbs_g: float = Field(default=200.0, ge=0)
    fat_g: float = Field(default=65.0, ge=0)
    fiber_g: float = Field(default=28.0, ge=0)
    sodium_mg: float = Field(default=2300.0, ge=0)
    sugar_g: float = Field(default=50.0, ge=0)


class UserGoalOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    effective_from: date
    calories_kcal: float
    protein_g: float
    carbs_g: float
    fat_g: float
    fiber_g: float
    sodium_mg: float
    sugar_g: float
