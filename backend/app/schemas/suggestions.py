from __future__ import annotations

from datetime import date as dt_date
from typing import Literal

from pydantic import BaseModel, Field

SuggestionFocus = Literal["auto", "protein", "fiber", "carbs", "balanced"]
CarbMode = Literal["total", "net"]
MealSlot = Literal["breakfast", "lunch", "dinner", "snack"]
UnitType = Literal["g", "oz", "lb", "portion", "serving", "package"]


class RemainingTargets(BaseModel):
    calories_kcal: float
    protein_g: float
    carbs_g: float
    fat_g: float
    fiber_g: float
    sugar_g: float
    sodium_mg: float


class LowMicronutrient(BaseModel):
    key: str
    name: str
    unit: str
    percent_dv: float
    total_amount: float
    fda_daily_value: float


class FoodSuggestionItem(BaseModel):
    food_id: int
    name: str
    brand: str | None = None
    source: str
    category: str | None = None
    image_url: str | None = None
    owner_name: str | None = None
    recommended_quantity: float
    unit_type: UnitType
    portion_id: int | None = None
    unit_label: str
    resolved_grams: float | None = None
    calories_kcal: float
    protein_g: float
    carbs_g: float
    net_carbs_g: float
    fat_g: float
    fiber_g: float
    reasons: list[str]
    in_user_library: bool


class DailySuggestionsOut(BaseModel):
    date: dt_date
    focus: SuggestionFocus
    carb_mode: CarbMode
    gemini_enabled: bool
    remaining: RemainingTargets
    highlights: list[str]
    low_micronutrients: list[LowMicronutrient]
    suggestions: list[FoodSuggestionItem]


class AiMealSuggestionsRequest(BaseModel):
    date: dt_date | None = None
    focus: SuggestionFocus = "auto"
    preferences: str | None = Field(default=None, max_length=300)


class AiMealIdeaItem(BaseModel):
    name: str
    amount: str
    matched_food_id: int | None = None
    matched_food_name: str | None = None
    recommended_quantity: float | None = None
    unit_type: UnitType | None = None
    portion_id: int | None = None
    unit_label: str | None = None


class AiMealIdea(BaseModel):
    title: str
    meal_slot: MealSlot
    summary: str
    why_it_fits: str
    estimated_calories_kcal: float
    estimated_protein_g: float
    estimated_carbs_g: float
    estimated_fat_g: float
    estimated_fiber_g: float
    items: list[AiMealIdeaItem]


class AiMealSuggestionsOut(BaseModel):
    date: dt_date
    focus: SuggestionFocus
    ideas: list[AiMealIdea]


class _GeminiAiMealIdeaItem(BaseModel):
    name: str
    amount: str
    matched_food_id: int | None = None
    search_query: str | None = None
    quantity_g: float | None = None


class _GeminiAiMealIdea(BaseModel):
    title: str
    meal_slot: MealSlot
    summary: str
    why_it_fits: str
    estimated_calories_kcal: float
    estimated_protein_g: float
    estimated_carbs_g: float
    estimated_fat_g: float
    estimated_fiber_g: float
    items: list[_GeminiAiMealIdeaItem]


class _GeminiAiMealSuggestionsPayload(BaseModel):
    ideas: list[_GeminiAiMealIdea]
