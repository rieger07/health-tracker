"""Add food_images and recipe_tags tables.

Revision ID: 0004_recipe_tags_and_food_images
Revises: 0003_user_carb_settings
Create Date: 2026-12-28 16:40:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0004_recipe_tags_and_food_images"
down_revision: Union[str, Sequence[str], None] = "0003_user_carb_settings"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "food_images",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("food_id", sa.Integer(), nullable=False),
        sa.Column("owner_user_id", sa.Integer(), nullable=False),
        sa.Column("filename", sa.String(length=255), nullable=False),
        sa.Column("content_type", sa.String(length=64), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["food_id"], ["foods.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["owner_user_id"], ["users.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("filename", name="uq_food_images_filename"),
        sa.UniqueConstraint(
            "food_id", "owner_user_id", name="uq_food_images_food_owner"
        ),
    )
    op.create_index(
        "ix_food_images_food_id", "food_images", ["food_id"], unique=False
    )
    op.create_index(
        "ix_food_images_owner_user_id",
        "food_images",
        ["owner_user_id"],
        unique=False,
    )

    op.create_table(
        "recipe_tags",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("recipe_id", sa.Integer(), nullable=False),
        sa.Column("tag", sa.String(length=32), nullable=False),
        sa.ForeignKeyConstraint(
            ["recipe_id"], ["recipes.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "recipe_id", "tag", name="uq_recipe_tags_recipe_tag"
        ),
    )
    op.create_index(
        "ix_recipe_tags_recipe_id", "recipe_tags", ["recipe_id"], unique=False
    )
    op.create_index("ix_recipe_tags_tag", "recipe_tags", ["tag"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_recipe_tags_tag", table_name="recipe_tags")
    op.drop_index("ix_recipe_tags_recipe_id", table_name="recipe_tags")
    op.drop_table("recipe_tags")
    op.drop_index("ix_food_images_owner_user_id", table_name="food_images")
    op.drop_index("ix_food_images_food_id", table_name="food_images")
    op.drop_table("food_images")
