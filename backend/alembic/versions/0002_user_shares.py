"""Add user_shares table for user-to-user sharing.

Revision ID: 0002_user_shares
Revises: 0001_initial
Create Date: 2026-12-28 16:20:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0002_user_shares"
down_revision: Union[str, Sequence[str], None] = "0001_initial"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "user_shares",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("owner_user_id", sa.Integer(), nullable=False),
        sa.Column("shared_with_user_id", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "owner_user_id != shared_with_user_id",
            name="ck_user_shares_not_self",
        ),
        sa.ForeignKeyConstraint(
            ["owner_user_id"], ["users.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["shared_with_user_id"], ["users.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "owner_user_id",
            "shared_with_user_id",
            name="uq_user_shares_owner_target",
        ),
    )
    op.create_index(
        "ix_user_shares_owner_user_id",
        "user_shares",
        ["owner_user_id"],
        unique=False,
    )
    op.create_index(
        "ix_user_shares_shared_with_user_id",
        "user_shares",
        ["shared_with_user_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_user_shares_shared_with_user_id", table_name="user_shares"
    )
    op.drop_index("ix_user_shares_owner_user_id", table_name="user_shares")
    op.drop_table("user_shares")
