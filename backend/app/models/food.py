from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Food(Base):
    __tablename__ = "foods"
    __table_args__ = (
        CheckConstraint(
            "source IN ('usda_foundation', 'usda_sr_legacy', 'open_food_facts', 'gemini_label', 'custom', 'recipe')",
            name="ck_foods_source",
        ),
        CheckConstraint(
            "basis_unit IN ('g', 'serving')",
            name="ck_foods_basis_unit",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    owner_user_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    source: Mapped[str] = mapped_column(String(32), nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    brand: Mapped[str | None] = mapped_column(String(255), nullable=True)
    category: Mapped[str | None] = mapped_column(String(128), nullable=True)
    barcode: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    fdc_id: Mapped[int | None] = mapped_column(Integer, nullable=True, unique=True)
    basis_unit: Mapped[str] = mapped_column(String(16), nullable=False, default="g")
    basis_amount: Mapped[float] = mapped_column(Float, nullable=False, default=100.0)
    serving_size_g: Mapped[float | None] = mapped_column(Float, nullable=True)
    serving_description: Mapped[str | None] = mapped_column(String(255), nullable=True)
    package_weight_g: Mapped[float | None] = mapped_column(Float, nullable=True)
    servings_per_package: Mapped[float | None] = mapped_column(Float, nullable=True)
    calories_kcal: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    protein_g: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    carbs_g: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    fat_g: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    fiber_g: Mapped[float | None] = mapped_column(Float, nullable=True)
    sugar_g: Mapped[float | None] = mapped_column(Float, nullable=True)
    added_sugar_g: Mapped[float | None] = mapped_column(Float, nullable=True)
    saturated_fat_g: Mapped[float | None] = mapped_column(Float, nullable=True)
    trans_fat_g: Mapped[float | None] = mapped_column(Float, nullable=True)
    cholesterol_mg: Mapped[float | None] = mapped_column(Float, nullable=True)
    sodium_mg: Mapped[float | None] = mapped_column(Float, nullable=True)
    is_archived: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )

    portions: Mapped[list[FoodPortion]] = relationship(
        "FoodPortion",
        back_populates="food",
        cascade="all, delete-orphan",
    )
    nutrient_values: Mapped[list[FoodNutrient]] = relationship(
        "FoodNutrient",
        back_populates="food",
        cascade="all, delete-orphan",
    )


class FoodPortion(Base):
    __tablename__ = "food_portions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    food_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("foods.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    label: Mapped[str] = mapped_column(String(255), nullable=False)
    gram_weight: Mapped[float | None] = mapped_column(Float, nullable=True)
    serving_multiplier: Mapped[float | None] = mapped_column(Float, nullable=True)
    is_default: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    food: Mapped[Food] = relationship("Food", back_populates="portions")


class Nutrient(Base):
    __tablename__ = "nutrients"
    __table_args__ = (
        CheckConstraint(
            "unit IN ('mg', 'ug', 'g')",
            name="ck_nutrients_unit",
        ),
        CheckConstraint(
            "category IN ('vitamin', 'mineral', 'lipid', 'other')",
            name="ck_nutrients_category",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    key: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    unit: Mapped[str] = mapped_column(String(16), nullable=False)
    category: Mapped[str] = mapped_column(String(32), nullable=False)
    usda_nutrient_id: Mapped[int | None] = mapped_column(
        Integer, unique=True, nullable=True
    )
    off_key: Mapped[str | None] = mapped_column(String(128), nullable=True)
    fda_daily_value: Mapped[float | None] = mapped_column(Float, nullable=True)


class FoodNutrient(Base):
    __tablename__ = "food_nutrients"

    food_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("foods.id", ondelete="CASCADE"),
        primary_key=True,
    )
    nutrient_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("nutrients.id", ondelete="CASCADE"),
        primary_key=True,
    )
    amount_per_basis: Mapped[float] = mapped_column(Float, nullable=False)

    food: Mapped[Food] = relationship("Food", back_populates="nutrient_values")
    nutrient: Mapped[Nutrient] = relationship("Nutrient")


class FoodImage(Base):
    __tablename__ = "food_images"
    __table_args__ = (
        UniqueConstraint(
            "food_id",
            "owner_user_id",
            name="uq_food_images_food_owner",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    food_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("foods.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    owner_user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    filename: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    content_type: Mapped[str] = mapped_column(String(64), nullable=False)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )
