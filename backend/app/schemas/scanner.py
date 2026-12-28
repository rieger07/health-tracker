from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class FoodPortionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    label: str
    gram_weight: float | None = None
    serving_multiplier: float | None = None
    is_default: bool


class NutrientAmountOut(BaseModel):
    key: str
    name: str
    unit: str
    category: str
    amount: float
    fda_daily_value: float | None = None
    percent_dv: float | None = None


class FoodDetail(BaseModel):
    id: int
    owner_user_id: int | None = None
    owner_name: str | None = None
    source: str
    name: str
    brand: str | None = None
    category: str | None = None
    barcode: str | None = None
    basis_unit: str
    basis_amount: float
    serving_size_g: float | None = None
    serving_description: str | None = None
    package_weight_g: float | None = None
    servings_per_package: float | None = None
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
    is_archived: bool
    image_url: str | None = None
    portions: list[FoodPortionOut] = Field(default_factory=list)
    micronutrients: list[NutrientAmountOut] = Field(default_factory=list)
    recipe_id: int | None = None


class BarcodeLookupResult(BaseModel):
    found: bool
    barcode: str
    gemini_enabled: bool
    food: FoodDetail | None = None
    source: str | None = None


class ExtractedMicronutrient(BaseModel):
    key: str
    amount: float | None = None
    unit: str | None = None
    percent_dv: float | None = None


class ExtractedNutritionLabel(BaseModel):
    name: str | None = None
    brand: str | None = None
    barcode: str | None = None
    serving_size_g: float | None = None
    serving_description: str | None = None
    servings_per_package: float | None = None
    package_weight_g: float | None = None
    calories_kcal: float | None = None
    protein_g: float | None = None
    carbs_g: float | None = None
    fat_g: float | None = None
    fiber_g: float | None = None
    sugar_g: float | None = None
    added_sugar_g: float | None = None
    saturated_fat_g: float | None = None
    trans_fat_g: float | None = None
    cholesterol_mg: float | None = None
    sodium_mg: float | None = None
    micronutrients: list[ExtractedMicronutrient] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


class LabelExtractionDraft(BaseModel):
    name: str | None = None
    brand: str | None = None
    barcode: str | None = None
    serving_size_g: float | None = None
    serving_description: str | None = None
    servings_per_package: float | None = None
    package_weight_g: float | None = None
    calories_kcal: float | None = None
    protein_g: float | None = None
    carbs_g: float | None = None
    fat_g: float | None = None
    fiber_g: float | None = None
    sugar_g: float | None = None
    added_sugar_g: float | None = None
    saturated_fat_g: float | None = None
    trans_fat_g: float | None = None
    cholesterol_mg: float | None = None
    sodium_mg: float | None = None
    micronutrients: dict[str, float] = Field(default_factory=dict)
    warnings: list[str] = Field(default_factory=list)
