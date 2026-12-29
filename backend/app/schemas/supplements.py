from __future__ import annotations

from datetime import date as dt_date

from pydantic import BaseModel, Field

from app.schemas.diary import FoodLogEntry, UnitType


class SupplementStackItemIn(BaseModel):
    food_id: int
    quantity: float = Field(default=1.0, gt=0)
    unit_type: UnitType = "serving"
    portion_id: int | None = None


class SupplementStackItemOut(BaseModel):
    id: int
    food_id: int
    food_name: str
    brand: str | None = None
    image_url: str | None = None
    quantity: float
    unit_type: UnitType
    portion_id: int | None = None
    unit_label: str
    calories_kcal: float
    micronutrient_count: int
    top_nutrients: list[str]


class SupplementStackLogIn(BaseModel):
    log_date: dt_date
    skip_already_logged: bool = True


class SupplementStackLogOut(BaseModel):
    logged_count: int
    skipped_count: int
    entries: list[FoodLogEntry]
