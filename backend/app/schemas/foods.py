from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

FoodSource = Literal[
    "usda_foundation",
    "usda_sr_legacy",
    "open_food_facts",
    "gemini_label",
    "custom",
    "recipe",
]

BasisUnit = Literal["g", "serving"]


class FoodPortionIn(BaseModel):
    label: str = Field(..., min_length=1, max_length=255)
    gram_weight: float | None = Field(default=None, gt=0)
    serving_multiplier: float | None = Field(default=None, gt=0)
    is_default: bool = False


class FoodPortion(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    label: str
    gram_weight: float | None = None
    serving_multiplier: float | None = None
    is_default: bool = False


class NutrientAmount(BaseModel):
    key: str
    name: str
    unit: str
    category: str
    amount: float
    fda_daily_value: float | None = None
    percent_dv: float | None = None


class FoodSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    owner_user_id: int | None = None
    owner_name: str | None = None
    image_url: str | None = None
    source: FoodSource
    name: str
    brand: str | None = None
    category: str | None = None
    barcode: str | None = None
    basis_unit: BasisUnit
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
    sodium_mg: float | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class FoodDetail(FoodSummary):
    added_sugar_g: float | None = None
    saturated_fat_g: float | None = None
    trans_fat_g: float | None = None
    cholesterol_mg: float | None = None
    is_archived: bool = False
    portions: list[FoodPortion] = Field(default_factory=list)
    micronutrients: list[NutrientAmount] = Field(default_factory=list)
    recipe_id: int | None = None


class FoodCreateInput(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    brand: str | None = Field(default=None, max_length=255)
    category: str | None = Field(default=None, max_length=128)
    barcode: str | None = Field(default=None, max_length=64)
    source: FoodSource = "custom"
    basis_unit: BasisUnit = "g"
    basis_amount: float = Field(default=100.0, gt=0)
    serving_size_g: float | None = Field(default=None, gt=0)
    serving_description: str | None = Field(default=None, max_length=255)
    package_weight_g: float | None = Field(default=None, gt=0)
    servings_per_package: float | None = Field(default=None, gt=0)
    calories_kcal: float = Field(..., ge=0)
    protein_g: float = Field(..., ge=0)
    carbs_g: float = Field(..., ge=0)
    fat_g: float = Field(..., ge=0)
    fiber_g: float | None = Field(default=None, ge=0)
    sugar_g: float | None = Field(default=None, ge=0)
    added_sugar_g: float | None = Field(default=None, ge=0)
    saturated_fat_g: float | None = Field(default=None, ge=0)
    trans_fat_g: float | None = Field(default=None, ge=0)
    cholesterol_mg: float | None = Field(default=None, ge=0)
    sodium_mg: float | None = Field(default=None, ge=0)
    micronutrients: dict[str, float] | None = None
    portions: list[FoodPortionIn] | None = None


class FoodUpdateInput(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    brand: str | None = Field(default=None, max_length=255)
    category: str | None = Field(default=None, max_length=128)
    barcode: str | None = Field(default=None, max_length=64)
    source: FoodSource | None = None
    basis_unit: BasisUnit | None = None
    basis_amount: float | None = Field(default=None, gt=0)
    serving_size_g: float | None = Field(default=None, gt=0)
    serving_description: str | None = Field(default=None, max_length=255)
    package_weight_g: float | None = Field(default=None, gt=0)
    servings_per_package: float | None = Field(default=None, gt=0)
    calories_kcal: float | None = Field(default=None, ge=0)
    protein_g: float | None = Field(default=None, ge=0)
    carbs_g: float | None = Field(default=None, ge=0)
    fat_g: float | None = Field(default=None, ge=0)
    fiber_g: float | None = Field(default=None, ge=0)
    sugar_g: float | None = Field(default=None, ge=0)
    added_sugar_g: float | None = Field(default=None, ge=0)
    saturated_fat_g: float | None = Field(default=None, ge=0)
    trans_fat_g: float | None = Field(default=None, ge=0)
    cholesterol_mg: float | None = Field(default=None, ge=0)
    sodium_mg: float | None = Field(default=None, ge=0)
    micronutrients: dict[str, float] | None = None
    portions: list[FoodPortionIn] | None = None


class UsdaImportStatus(BaseModel):
    state: Literal["idle", "running", "completed", "error"]
    message: str | None = None
    imported_count: int = 0
    total_usda_foods: int = 0
    started_at: datetime | None = None
    finished_at: datetime | None = None


FoodLibraryScope = Literal["all", "mine", "shared", "scanned"]
FoodLibrarySort = Literal["updated", "created", "name"]


class FoodLibraryCounts(BaseModel):
    all: int
    mine: int
    shared: int
    scanned: int


class FoodLibraryOut(BaseModel):
    items: list[FoodSummary] = Field(default_factory=list)
    total: int
    counts: FoodLibraryCounts
