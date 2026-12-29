"""Add supplement meal slot to food_logs and daily_supplement_stack table.

Revision ID: 0007_supplements_slot_and_daily_stack
Revises: 0006_user_goal_plan
Create Date: 2026-12-28 20:17:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0007_supplements_slot_and_daily_stack"
down_revision: Union[str, Sequence[str], None] = "0006_user_goal_plan"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("food_logs", recreate="always") as batch_op:
        batch_op.drop_constraint("ck_food_logs_meal_slot", type_="check")
        batch_op.create_check_constraint(
            "ck_food_logs_meal_slot",
            "meal_slot IN ('breakfast', 'lunch', 'dinner', 'snack', 'supplement')",
        )

    op.create_table(
        "daily_supplement_stack",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("food_id", sa.Integer(), nullable=False),
        sa.Column(
            "quantity", sa.Float(), nullable=False, server_default="1.0"
        ),
        sa.Column(
            "unit_type",
            sa.String(length=16),
            nullable=False,
            server_default="serving",
        ),
        sa.Column("portion_id", sa.Integer(), nullable=True),
        sa.Column(
            "sort_order", sa.Integer(), nullable=False, server_default="0"
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "quantity > 0", name="ck_daily_supplement_stack_qty_pos"
        ),
        sa.CheckConstraint(
            "unit_type IN ('g', 'oz', 'lb', 'portion', 'serving', 'package')",
            name="ck_daily_supplement_stack_unit_type",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["food_id"], ["foods.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["portion_id"], ["food_portions.id"], ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "food_id",
            name="uq_daily_supplement_stack_user_food",
        ),
    )
    op.create_index(
        "ix_daily_supplement_stack_user_id",
        "daily_supplement_stack",
        ["user_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_daily_supplement_stack_user_id",
        table_name="daily_supplement_stack",
    )
    op.drop_table("daily_supplement_stack")

    op.execute("DELETE FROM food_logs WHERE meal_slot = 'supplement'")
    with op.batch_alter_table("food_logs", recreate="always") as batch_op:
        batch_op.drop_constraint("ck_food_logs_meal_slot", type_="check")
        batch_op.create_check_constraint(
            "ck_food_logs_meal_slot",
            "meal_slot IN ('breakfast', 'lunch', 'dinner', 'snack')",
        )
