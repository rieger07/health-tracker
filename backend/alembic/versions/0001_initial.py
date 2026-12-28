"""Initial schema for Ration.

Revision ID: 0001_initial
Revises:
Create Date: 2026-12-28 00:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0001_initial"
down_revision: Union[str, Sequence[str], None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "users",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("display_name", sa.String(length=120), nullable=False),
        sa.Column("password_hash", sa.String(length=255), nullable=False),
        sa.Column("is_admin", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column(
            "unit_system",
            sa.String(length=16),
            nullable=False,
            server_default="imperial",
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "unit_system IN ('metric', 'imperial')", name="ck_users_unit_system"
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_users_email", "users", ["email"], unique=True)

    op.create_table(
        "nutrients",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("key", sa.String(length=64), nullable=False),
        sa.Column("name", sa.String(length=128), nullable=False),
        sa.Column("unit", sa.String(length=16), nullable=False),
        sa.Column("category", sa.String(length=32), nullable=False),
        sa.Column("usda_nutrient_id", sa.Integer(), nullable=True),
        sa.Column("off_key", sa.String(length=128), nullable=True),
        sa.Column("fda_daily_value", sa.Float(), nullable=True),
        sa.CheckConstraint("unit IN ('mg', 'ug', 'g')", name="ck_nutrients_unit"),
        sa.CheckConstraint(
            "category IN ('vitamin', 'mineral', 'lipid', 'other')",
            name="ck_nutrients_category",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("key", name="uq_nutrients_key"),
        sa.UniqueConstraint("usda_nutrient_id", name="uq_nutrients_usda_nutrient_id"),
    )

    op.create_table(
        "user_goals",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("effective_from", sa.Date(), nullable=False),
        sa.Column(
            "calories_kcal", sa.Float(), nullable=False, server_default="2000.0"
        ),
        sa.Column("protein_g", sa.Float(), nullable=False, server_default="150.0"),
        sa.Column("carbs_g", sa.Float(), nullable=False, server_default="200.0"),
        sa.Column("fat_g", sa.Float(), nullable=False, server_default="65.0"),
        sa.Column("fiber_g", sa.Float(), nullable=False, server_default="28.0"),
        sa.Column("sodium_mg", sa.Float(), nullable=False, server_default="2300.0"),
        sa.Column("sugar_g", sa.Float(), nullable=False, server_default="50.0"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id", "effective_from", name="uq_user_goals_user_id_effective_from"
        ),
    )
    op.create_index("ix_user_goals_user_id", "user_goals", ["user_id"], unique=False)
    op.create_index(
        "ix_user_goals_effective_from", "user_goals", ["effective_from"], unique=False
    )

    op.create_table(
        "foods",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("owner_user_id", sa.Integer(), nullable=True),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("brand", sa.String(length=255), nullable=True),
        sa.Column("category", sa.String(length=128), nullable=True),
        sa.Column("barcode", sa.String(length=64), nullable=True),
        sa.Column("fdc_id", sa.Integer(), nullable=True),
        sa.Column(
            "basis_unit", sa.String(length=16), nullable=False, server_default="g"
        ),
        sa.Column(
            "basis_amount", sa.Float(), nullable=False, server_default="100.0"
        ),
        sa.Column("serving_size_g", sa.Float(), nullable=True),
        sa.Column("serving_description", sa.String(length=255), nullable=True),
        sa.Column("package_weight_g", sa.Float(), nullable=True),
        sa.Column("servings_per_package", sa.Float(), nullable=True),
        sa.Column(
            "calories_kcal", sa.Float(), nullable=False, server_default="0.0"
        ),
        sa.Column("protein_g", sa.Float(), nullable=False, server_default="0.0"),
        sa.Column("carbs_g", sa.Float(), nullable=False, server_default="0.0"),
        sa.Column("fat_g", sa.Float(), nullable=False, server_default="0.0"),
        sa.Column("fiber_g", sa.Float(), nullable=True),
        sa.Column("sugar_g", sa.Float(), nullable=True),
        sa.Column("added_sugar_g", sa.Float(), nullable=True),
        sa.Column("saturated_fat_g", sa.Float(), nullable=True),
        sa.Column("trans_fat_g", sa.Float(), nullable=True),
        sa.Column("cholesterol_mg", sa.Float(), nullable=True),
        sa.Column("sodium_mg", sa.Float(), nullable=True),
        sa.Column(
            "is_archived", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "source IN ('usda_foundation', 'usda_sr_legacy', 'open_food_facts', 'gemini_label', 'custom', 'recipe')",
            name="ck_foods_source",
        ),
        sa.CheckConstraint(
            "basis_unit IN ('g', 'serving')", name="ck_foods_basis_unit"
        ),
        sa.ForeignKeyConstraint(
            ["owner_user_id"], ["users.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("fdc_id", name="uq_foods_fdc_id"),
    )
    op.create_index("ix_foods_owner_user_id", "foods", ["owner_user_id"], unique=False)
    op.create_index("ix_foods_barcode", "foods", ["barcode"], unique=False)

    op.create_table(
        "food_portions",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("food_id", sa.Integer(), nullable=False),
        sa.Column("label", sa.String(length=255), nullable=False),
        sa.Column("gram_weight", sa.Float(), nullable=True),
        sa.Column("serving_multiplier", sa.Float(), nullable=True),
        sa.Column(
            "is_default", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
        sa.ForeignKeyConstraint(["food_id"], ["foods.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_food_portions_food_id", "food_portions", ["food_id"], unique=False
    )

    op.create_table(
        "food_nutrients",
        sa.Column("food_id", sa.Integer(), nullable=False),
        sa.Column("nutrient_id", sa.Integer(), nullable=False),
        sa.Column("amount_per_basis", sa.Float(), nullable=False),
        sa.ForeignKeyConstraint(["food_id"], ["foods.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["nutrient_id"], ["nutrients.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("food_id", "nutrient_id"),
    )

    op.create_table(
        "recipes",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("food_id", sa.Integer(), nullable=False),
        sa.Column("owner_user_id", sa.Integer(), nullable=False),
        sa.Column("servings_yield", sa.Float(), nullable=False),
        sa.Column("total_cooked_weight_g", sa.Float(), nullable=True),
        sa.Column("instructions", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "servings_yield > 0", name="ck_recipes_servings_yield_positive"
        ),
        sa.ForeignKeyConstraint(["food_id"], ["foods.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["owner_user_id"], ["users.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("food_id", name="uq_recipes_food_id"),
    )
    op.create_index(
        "ix_recipes_owner_user_id", "recipes", ["owner_user_id"], unique=False
    )

    op.create_table(
        "recipe_ingredients",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("recipe_id", sa.Integer(), nullable=False),
        sa.Column("ingredient_food_id", sa.Integer(), nullable=False),
        sa.Column("quantity", sa.Float(), nullable=False),
        sa.Column("unit_type", sa.String(length=16), nullable=False),
        sa.Column("portion_id", sa.Integer(), nullable=True),
        sa.Column("resolved_grams", sa.Float(), nullable=True),
        sa.Column("basis_factor", sa.Float(), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False, server_default="0"),
        sa.CheckConstraint(
            "quantity > 0", name="ck_recipe_ingredients_quantity_positive"
        ),
        sa.CheckConstraint(
            "unit_type IN ('g', 'oz', 'lb', 'portion', 'serving', 'package')",
            name="ck_recipe_ingredients_unit_type",
        ),
        sa.ForeignKeyConstraint(
            ["recipe_id"], ["recipes.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["ingredient_food_id"], ["foods.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["portion_id"], ["food_portions.id"], ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_recipe_ingredients_recipe_id",
        "recipe_ingredients",
        ["recipe_id"],
        unique=False,
    )

    op.create_table(
        "food_logs",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("log_date", sa.Date(), nullable=False),
        sa.Column("meal_slot", sa.String(length=16), nullable=False),
        sa.Column("food_id", sa.Integer(), nullable=True),
        sa.Column("food_name_snapshot", sa.String(length=255), nullable=False),
        sa.Column("quantity", sa.Float(), nullable=False),
        sa.Column("unit_label", sa.String(length=128), nullable=False),
        sa.Column("resolved_grams", sa.Float(), nullable=True),
        sa.Column("basis_factor", sa.Float(), nullable=False),
        sa.Column("calories_kcal", sa.Float(), nullable=False),
        sa.Column("protein_g", sa.Float(), nullable=False),
        sa.Column("carbs_g", sa.Float(), nullable=False),
        sa.Column("fat_g", sa.Float(), nullable=False),
        sa.Column("fiber_g", sa.Float(), nullable=True),
        sa.Column("sugar_g", sa.Float(), nullable=True),
        sa.Column("added_sugar_g", sa.Float(), nullable=True),
        sa.Column("saturated_fat_g", sa.Float(), nullable=True),
        sa.Column("trans_fat_g", sa.Float(), nullable=True),
        sa.Column("cholesterol_mg", sa.Float(), nullable=True),
        sa.Column("sodium_mg", sa.Float(), nullable=True),
        sa.Column(
            "micronutrients_json",
            sa.Text(),
            nullable=False,
            server_default="{}",
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "meal_slot IN ('breakfast', 'lunch', 'dinner', 'snack')",
            name="ck_food_logs_meal_slot",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["food_id"], ["foods.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_food_logs_user_id_log_date",
        "food_logs",
        ["user_id", "log_date"],
        unique=False,
    )

    op.create_table(
        "weight_logs",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("log_date", sa.Date(), nullable=False),
        sa.Column("weight_kg", sa.Float(), nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id", "log_date", name="uq_weight_logs_user_id_log_date"
        ),
    )
    op.create_index(
        "ix_weight_logs_user_id_log_date",
        "weight_logs",
        ["user_id", "log_date"],
        unique=False,
    )

    op.execute(
        "CREATE VIRTUAL TABLE IF NOT EXISTS foods_fts "
        "USING fts5(food_id UNINDEXED, name, brand, category)"
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS foods_fts")
    op.drop_index("ix_weight_logs_user_id_log_date", table_name="weight_logs")
    op.drop_table("weight_logs")
    op.drop_index("ix_food_logs_user_id_log_date", table_name="food_logs")
    op.drop_table("food_logs")
    op.drop_index(
        "ix_recipe_ingredients_recipe_id", table_name="recipe_ingredients"
    )
    op.drop_table("recipe_ingredients")
    op.drop_index("ix_recipes_owner_user_id", table_name="recipes")
    op.drop_table("recipes")
    op.drop_table("food_nutrients")
    op.drop_index("ix_food_portions_food_id", table_name="food_portions")
    op.drop_table("food_portions")
    op.drop_index("ix_foods_barcode", table_name="foods")
    op.drop_index("ix_foods_owner_user_id", table_name="foods")
    op.drop_table("foods")
    op.drop_index("ix_user_goals_effective_from", table_name="user_goals")
    op.drop_index("ix_user_goals_user_id", table_name="user_goals")
    op.drop_table("user_goals")
    op.drop_table("nutrients")
    op.drop_index("ix_users_email", table_name="users")
    op.drop_table("users")
