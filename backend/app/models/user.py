from __future__ import annotations

from datetime import date, datetime, timezone

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint(
            "unit_system IN ('metric', 'imperial')",
            name="ck_users_unit_system",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    email: Mapped[str] = mapped_column(
        String(320), unique=True, nullable=False, index=True
    )
    display_name: Mapped[str] = mapped_column(String(120), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    is_admin: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    unit_system: Mapped[str] = mapped_column(
        String(16), nullable=False, default="imperial"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )

    goals: Mapped[list[UserGoal]] = relationship(
        "UserGoal", back_populates="user", cascade="all, delete-orphan"
    )


class UserGoal(Base):
    __tablename__ = "user_goals"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "effective_from",
            name="uq_user_goals_user_id_effective_from",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    effective_from: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    calories_kcal: Mapped[float] = mapped_column(Float, nullable=False, default=2000.0)
    protein_g: Mapped[float] = mapped_column(Float, nullable=False, default=150.0)
    carbs_g: Mapped[float] = mapped_column(Float, nullable=False, default=200.0)
    fat_g: Mapped[float] = mapped_column(Float, nullable=False, default=65.0)
    fiber_g: Mapped[float] = mapped_column(Float, nullable=False, default=28.0)
    sodium_mg: Mapped[float] = mapped_column(Float, nullable=False, default=2300.0)
    sugar_g: Mapped[float] = mapped_column(Float, nullable=False, default=50.0)

    user: Mapped[User] = relationship("User", back_populates="goals")


class UserShare(Base):
    __tablename__ = "user_shares"
    __table_args__ = (
        UniqueConstraint(
            "owner_user_id",
            "shared_with_user_id",
            name="uq_user_shares_owner_target",
        ),
        CheckConstraint(
            "owner_user_id != shared_with_user_id",
            name="ck_user_shares_not_self",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    owner_user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    shared_with_user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )


class UserCarbSettings(Base):
    __tablename__ = "user_carb_settings"
    __table_args__ = (
        CheckConstraint(
            "carb_mode IN ('total', 'net')",
            name="ck_user_carb_settings_mode",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        unique=True,
        nullable=False,
        index=True,
    )
    carb_mode: Mapped[str] = mapped_column(
        String(16), nullable=False, default="total"
    )
    exclude_fiber: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    exclude_sugar_alcohols: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True
    )
    exclude_allulose: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True
    )
    exclude_fructose: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False
    )


class UserBodyProfile(Base):
    __tablename__ = "user_body_profile"
    __table_args__ = (
        CheckConstraint(
            "sex IN ('male', 'female', 'unspecified')",
            name="ck_user_body_profile_sex",
        ),
        CheckConstraint(
            "activity_level IN ('sedentary', 'light', 'moderate', 'active', 'very_active')",
            name="ck_user_body_profile_activity_level",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        unique=True,
        nullable=False,
        index=True,
    )
    height_cm: Mapped[float | None] = mapped_column(Float, nullable=True)
    birth_year: Mapped[int | None] = mapped_column(Integer, nullable=True)
    sex: Mapped[str] = mapped_column(
        String(16), nullable=False, default="unspecified"
    )
    activity_level: Mapped[str] = mapped_column(
        String(16), nullable=False, default="moderate"
    )
    goal_weight_kg: Mapped[float | None] = mapped_column(Float, nullable=True)
    waist_cm: Mapped[float | None] = mapped_column(Float, nullable=True)
    neck_cm: Mapped[float | None] = mapped_column(Float, nullable=True)
    hip_cm: Mapped[float | None] = mapped_column(Float, nullable=True)
    visible_metrics_json: Mapped[str] = mapped_column(
        Text, nullable=False, default="{}"
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )


class UserGoalPlan(Base):
    __tablename__ = "user_goal_plan"
    __table_args__ = (
        CheckConstraint(
            "goal_type IN ('lose', 'maintain', 'gain')",
            name="ck_user_goal_plan_goal_type",
        ),
        CheckConstraint(
            "pace_kg_per_month >= 0",
            name="ck_user_goal_plan_pace_nonneg",
        ),
        CheckConstraint(
            "macro_preset IN ('balanced', 'high_protein', 'low_carb', 'custom')",
            name="ck_user_goal_plan_macro_preset",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        unique=True,
        nullable=False,
        index=True,
    )
    goal_type: Mapped[str] = mapped_column(
        String(16), nullable=False, default="maintain"
    )
    pace_kg_per_month: Mapped[float] = mapped_column(
        Float, nullable=False, default=0.0
    )
    macro_preset: Mapped[str] = mapped_column(
        String(24), nullable=False, default="balanced"
    )
    auto_sync_goals: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )
