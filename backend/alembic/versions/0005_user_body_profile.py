"""Add user_body_profile table for body metrics and visibility toggles.

Revision ID: 0005_user_body_profile
Revises: 0004_recipe_tags_and_food_images
Create Date: 2026-12-28 18:10:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0005_user_body_profile"
down_revision: Union[str, Sequence[str], None] = "0004_recipe_tags_and_food_images"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "user_body_profile",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("height_cm", sa.Float(), nullable=True),
        sa.Column("birth_year", sa.Integer(), nullable=True),
        sa.Column(
            "sex",
            sa.String(length=16),
            nullable=False,
            server_default="unspecified",
        ),
        sa.Column(
            "activity_level",
            sa.String(length=16),
            nullable=False,
            server_default="moderate",
        ),
        sa.Column("goal_weight_kg", sa.Float(), nullable=True),
        sa.Column("waist_cm", sa.Float(), nullable=True),
        sa.Column("neck_cm", sa.Float(), nullable=True),
        sa.Column("hip_cm", sa.Float(), nullable=True),
        sa.Column(
            "visible_metrics_json",
            sa.Text(),
            nullable=False,
            server_default="{}",
        ),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "sex IN ('male', 'female', 'unspecified')",
            name="ck_user_body_profile_sex",
        ),
        sa.CheckConstraint(
            "activity_level IN ('sedentary', 'light', 'moderate', 'active', 'very_active')",
            name="ck_user_body_profile_activity_level",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_user_body_profile_user_id",
        "user_body_profile",
        ["user_id"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_user_body_profile_user_id", table_name="user_body_profile"
    )
    op.drop_table("user_body_profile")
