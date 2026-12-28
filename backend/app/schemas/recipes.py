from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

UnitType = Literal["g", "oz", "lb", "portion", "serving", "package"]


class RecipeIngredientIn(BaseModel):
    ingredient_food_id: int
    quantity: float = Field(gt=0)
    unit_type: UnitType
    portion_id: int | None = None


class RecipeCreateIn(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    instructions: str | None = None
    category: str | None = Field(default=None, max_length=128)
    tags: list[str] = Field(default_factory=list, max_length=10)
    servings_yield: float = Field(gt=0)
    total_cooked_weight_g: float | None = Field(default=None, gt=0)
    ingredients: list[RecipeIngredientIn] = Field(default_factory=list)


class RecipeUpdateIn(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    instructions: str | None = None
    category: str | None = Field(default=None, max_length=128)
    tags: list[str] = Field(default_factory=list, max_length=10)
    servings_yield: float = Field(gt=0)
    total_cooked_weight_g: float | None = Field(default=None, gt=0)
    ingredients: list[RecipeIngredientIn] = Field(default_factory=list)


class RecipeNutrientOut(BaseModel):
    key: str
    name: str
    unit: str
    category: str
    amount: float
    fda_daily_value: float | None = None
    percent_dv: float | None = None


class RecipeMacrosOut(BaseModel):
    calories_kcal: float
    protein_g: float
    carbs_g: float
    fat_g: float
    fiber_g: float | None = None
    sugar_g: float | None = None
    added_sugar_g: float | None = None
    saturated_fat_g: float | None = None
    trans_fat_g: float | None = None
    cholesterol_mg: float | None = None
    sodium_mg: float | None = None


class RecipeIngredientOut(BaseModel):
    id: int
    ingredient_food_id: int
    ingredient_name: str
    ingredient_brand: str | None = None
    quantity: float
    unit_type: str
    portion_id: int | None = None
    portion_label: str | None = None
    unit_label: str
    resolved_grams: float | None = None
    basis_factor: float
    sort_order: int
    calories_kcal: float
    protein_g: float
    carbs_g: float
    fat_g: float


class RecipeSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    food_id: int
    owner_user_id: int
    owner_name: str | None = None
    is_owner: bool = True
    name: str
    category: str | None = None
    tags: list[str] = Field(default_factory=list)
    image_url: str | None = None
    servings_yield: float
    total_cooked_weight_g: float | None = None
    ingredient_count: int
    per_serving: RecipeMacrosOut
    total_macros: RecipeMacrosOut
    created_at: datetime
    updated_at: datetime


class RecipeDetail(RecipeSummary):
    instructions: str | None = None
    basis_unit: str
    basis_amount: float
    serving_size_g: float | None = None
    ingredients: list[RecipeIngredientOut]
    micronutrients_total: list[RecipeNutrientOut]
    micronutrients_per_serving: list[RecipeNutrientOut]
