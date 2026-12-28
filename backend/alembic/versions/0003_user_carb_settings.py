"""Add user_carb_settings table for net carbohydrate calculation settings.

Revision ID: 0003_user_carb_settings
Revises: 0002_user_shares
Create Date: 2026-12-28 16:32:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0003_user_carb_settings"
down_revision: Union[str, Sequence[str], None] = "0002_user_shares"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "user_carb_settings",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column(
            "carb_mode",
            sa.String(length=16),
            nullable=False,
            server_default="total",
        ),
        sa.Column(
            "exclude_fiber",
            sa.Boolean(),
            nullable=False,
            server_default=sa.true(),
        ),
        sa.Column(
            "exclude_sugar_alcohols",
            sa.Boolean(),
            nullable=False,
            server_default=sa.true(),
        ),
        sa.Column(
            "exclude_allulose",
            sa.Boolean(),
            nullable=False,
            server_default=sa.true(),
        ),
        sa.Column(
            "exclude_fructose",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
        sa.CheckConstraint(
            "carb_mode IN ('total', 'net')",
            name="ck_user_carb_settings_mode",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_user_carb_settings_user_id",
        "user_carb_settings",
        ["user_id"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_user_carb_settings_user_id", table_name="user_carb_settings"
    )
    op.drop_table("user_carb_settings")
