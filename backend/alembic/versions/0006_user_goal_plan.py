"""Add user_goal_plan table for biometric weight goal and pace planning.

Revision ID: 0006_user_goal_plan
Revises: 0005_user_body_profile
Create Date: 2026-12-28 19:16:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0006_user_goal_plan"
down_revision: Union[str, Sequence[str], None] = "0005_user_body_profile"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "user_goal_plan",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column(
            "goal_type",
            sa.String(length=16),
            nullable=False,
            server_default="maintain",
        ),
        sa.Column(
            "pace_kg_per_month",
            sa.Float(),
            nullable=False,
            server_default="0.0",
        ),
        sa.Column(
            "macro_preset",
            sa.String(length=24),
            nullable=False,
            server_default="balanced",
        ),
        sa.Column(
            "auto_sync_goals",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "goal_type IN ('lose', 'maintain', 'gain')",
            name="ck_user_goal_plan_goal_type",
        ),
        sa.CheckConstraint(
            "pace_kg_per_month >= 0",
            name="ck_user_goal_plan_pace_nonneg",
        ),
        sa.CheckConstraint(
            "macro_preset IN ('balanced', 'high_protein', 'low_carb', 'custom')",
            name="ck_user_goal_plan_macro_preset",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_user_goal_plan_user_id",
        "user_goal_plan",
        ["user_id"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("ix_user_goal_plan_user_id", table_name="user_goal_plan")
    op.drop_table("user_goal_plan")
