from __future__ import annotations

from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

CarbMode = Literal["total", "net"]


class UserGoalUpsert(BaseModel):
    effective_from: date | None = None
    calories_kcal: float = Field(default=2000.0, gt=0)
    protein_g: float = Field(default=150.0, ge=0)
    carbs_g: float = Field(default=200.0, ge=0)
    fat_g: float = Field(default=65.0, ge=0)
    fiber_g: float = Field(default=28.0, ge=0)
    sodium_mg: float = Field(default=2300.0, ge=0)
    sugar_g: float = Field(default=50.0, ge=0)
    carb_mode: CarbMode | None = None
    exclude_fiber: bool | None = None
    exclude_sugar_alcohols: bool | None = None
    exclude_allulose: bool | None = None
    exclude_fructose: bool | None = None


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
    carb_mode: CarbMode = "total"
    exclude_fiber: bool = True
    exclude_sugar_alcohols: bool = True
    exclude_allulose: bool = True
    exclude_fructose: bool = False
