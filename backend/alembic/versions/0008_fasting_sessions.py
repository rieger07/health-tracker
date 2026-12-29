"""Add fasting_sessions table for optional fasting tracking.

Revision ID: 0008_fasting_sessions
Revises: 0007_supplements_slot_and_daily_stack
Create Date: 2026-12-28 20:25:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0008_fasting_sessions"
down_revision: Union[str, Sequence[str], None] = "0007_supplements_slot_and_daily_stack"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "fasting_sessions",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "target_hours", sa.Float(), nullable=False, server_default="16.0"
        ),
        sa.Column(
            "is_fasting_day",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
        sa.Column("fast_date", sa.Date(), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "target_hours > 0 AND target_hours <= 168",
            name="ck_fasting_sessions_target_hours",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_fasting_sessions_user_id",
        "fasting_sessions",
        ["user_id"],
        unique=False,
    )
    op.create_index(
        "ix_fasting_sessions_user_id_started_at",
        "fasting_sessions",
        ["user_id", "started_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_fasting_sessions_user_id_started_at",
        table_name="fasting_sessions",
    )
    op.drop_index(
        "ix_fasting_sessions_user_id",
        table_name="fasting_sessions",
    )
    op.drop_table("fasting_sessions")
