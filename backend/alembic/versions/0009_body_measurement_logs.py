"""Add body_measurement_logs table for historical BMI and body fat tracking.

Revision ID: 0009_body_measurement_logs
Revises: 0008_fasting_sessions
Create Date: 2026-12-30 22:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0009_body_measurement_logs"
down_revision: Union[str, Sequence[str], None] = "0008_fasting_sessions"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "body_measurement_logs",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("log_date", sa.Date(), nullable=False),
        sa.Column("waist_cm", sa.Float(), nullable=True),
        sa.Column("neck_cm", sa.Float(), nullable=True),
        sa.Column("hip_cm", sa.Float(), nullable=True),
        sa.Column("body_fat_pct", sa.Float(), nullable=True),
        sa.Column("body_fat_source", sa.String(length=16), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "waist_cm IS NULL OR (waist_cm >= 30 AND waist_cm <= 300)",
            name="ck_body_measurement_logs_waist_cm",
        ),
        sa.CheckConstraint(
            "neck_cm IS NULL OR (neck_cm >= 15 AND neck_cm <= 100)",
            name="ck_body_measurement_logs_neck_cm",
        ),
        sa.CheckConstraint(
            "hip_cm IS NULL OR (hip_cm >= 40 AND hip_cm <= 300)",
            name="ck_body_measurement_logs_hip_cm",
        ),
        sa.CheckConstraint(
            "body_fat_pct IS NULL OR (body_fat_pct >= 3 AND body_fat_pct <= 65)",
            name="ck_body_measurement_logs_body_fat_pct",
        ),
        sa.CheckConstraint(
            "body_fat_source IS NULL OR body_fat_source IN ('us_navy', 'manual')",
            name="ck_body_measurement_logs_body_fat_source",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "log_date",
            name="uq_body_measurement_logs_user_id_log_date",
        ),
    )
    op.create_index(
        "ix_body_measurement_logs_user_id_log_date",
        "body_measurement_logs",
        ["user_id", "log_date"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_body_measurement_logs_user_id_log_date",
        table_name="body_measurement_logs",
    )
    op.drop_table("body_measurement_logs")
