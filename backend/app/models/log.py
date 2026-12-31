from __future__ import annotations

from datetime import date, datetime, timezone

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class FoodLog(Base):
    __tablename__ = "food_logs"
    __table_args__ = (
        CheckConstraint(
            "meal_slot IN ('breakfast', 'lunch', 'dinner', 'snack', 'supplement')",
            name="ck_food_logs_meal_slot",
        ),
        Index("ix_food_logs_user_id_log_date", "user_id", "log_date"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    log_date: Mapped[date] = mapped_column(Date, nullable=False)
    meal_slot: Mapped[str] = mapped_column(String(16), nullable=False)
    food_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("foods.id", ondelete="SET NULL"),
        nullable=True,
    )
    food_name_snapshot: Mapped[str] = mapped_column(String(255), nullable=False)
    quantity: Mapped[float] = mapped_column(Float, nullable=False)
    unit_label: Mapped[str] = mapped_column(String(128), nullable=False)
    resolved_grams: Mapped[float | None] = mapped_column(Float, nullable=True)
    basis_factor: Mapped[float] = mapped_column(Float, nullable=False)
    calories_kcal: Mapped[float] = mapped_column(Float, nullable=False)
    protein_g: Mapped[float] = mapped_column(Float, nullable=False)
    carbs_g: Mapped[float] = mapped_column(Float, nullable=False)
    fat_g: Mapped[float] = mapped_column(Float, nullable=False)
    fiber_g: Mapped[float | None] = mapped_column(Float, nullable=True)
    sugar_g: Mapped[float | None] = mapped_column(Float, nullable=True)
    added_sugar_g: Mapped[float | None] = mapped_column(Float, nullable=True)
    saturated_fat_g: Mapped[float | None] = mapped_column(Float, nullable=True)
    trans_fat_g: Mapped[float | None] = mapped_column(Float, nullable=True)
    cholesterol_mg: Mapped[float | None] = mapped_column(Float, nullable=True)
    sodium_mg: Mapped[float | None] = mapped_column(Float, nullable=True)
    micronutrients_json: Mapped[str] = mapped_column(
        Text, nullable=False, default="{}"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )


class WeightLog(Base):
    __tablename__ = "weight_logs"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "log_date",
            name="uq_weight_logs_user_id_log_date",
        ),
        Index("ix_weight_logs_user_id_log_date", "user_id", "log_date"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    log_date: Mapped[date] = mapped_column(Date, nullable=False)
    weight_kg: Mapped[float] = mapped_column(Float, nullable=False)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)


class UserSupplementStackItem(Base):
    __tablename__ = "daily_supplement_stack"
    __table_args__ = (
        CheckConstraint(
            "quantity > 0",
            name="ck_daily_supplement_stack_qty_pos",
        ),
        CheckConstraint(
            "unit_type IN ('g', 'oz', 'lb', 'portion', 'serving', 'package')",
            name="ck_daily_supplement_stack_unit_type",
        ),
        UniqueConstraint(
            "user_id",
            "food_id",
            name="uq_daily_supplement_stack_user_food",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    food_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("foods.id", ondelete="CASCADE"),
        nullable=False,
    )
    quantity: Mapped[float] = mapped_column(Float, nullable=False, default=1.0)
    unit_type: Mapped[str] = mapped_column(
        String(16), nullable=False, default="serving"
    )
    portion_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("food_portions.id", ondelete="SET NULL"),
        nullable=True,
    )
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )


class FastingSession(Base):
    __tablename__ = "fasting_sessions"
    __table_args__ = (
        CheckConstraint(
            "target_hours > 0 AND target_hours <= 168",
            name="ck_fasting_sessions_target_hours",
        ),
        Index("ix_fasting_sessions_user_id_started_at", "user_id", "started_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    ended_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    target_hours: Mapped[float] = mapped_column(
        Float, nullable=False, default=16.0
    )
    is_fasting_day: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False
    )
    fast_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )


class BodyMeasurementLog(Base):
    __tablename__ = "body_measurement_logs"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "log_date",
            name="uq_body_measurement_logs_user_id_log_date",
        ),
        Index("ix_body_measurement_logs_user_id_log_date", "user_id", "log_date"),
        CheckConstraint(
            "waist_cm IS NULL OR (waist_cm >= 30 AND waist_cm <= 300)",
            name="ck_body_measurement_logs_waist_cm",
        ),
        CheckConstraint(
            "neck_cm IS NULL OR (neck_cm >= 15 AND neck_cm <= 100)",
            name="ck_body_measurement_logs_neck_cm",
        ),
        CheckConstraint(
            "hip_cm IS NULL OR (hip_cm >= 40 AND hip_cm <= 300)",
            name="ck_body_measurement_logs_hip_cm",
        ),
        CheckConstraint(
            "body_fat_pct IS NULL OR (body_fat_pct >= 3 AND body_fat_pct <= 65)",
            name="ck_body_measurement_logs_body_fat_pct",
        ),
        CheckConstraint(
            "body_fat_source IS NULL OR body_fat_source IN ('us_navy', 'manual')",
            name="ck_body_measurement_logs_body_fat_source",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    log_date: Mapped[date] = mapped_column(Date, nullable=False)
    waist_cm: Mapped[float | None] = mapped_column(Float, nullable=True)
    neck_cm: Mapped[float | None] = mapped_column(Float, nullable=True)
    hip_cm: Mapped[float | None] = mapped_column(Float, nullable=True)
    body_fat_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    body_fat_source: Mapped[str | None] = mapped_column(String(16), nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )
