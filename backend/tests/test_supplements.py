from __future__ import annotations

import sqlite3
from datetime import date
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.database import create_engine_for_path, init_db
from app.models.food import Food, FoodNutrient, Nutrient

BACKEND_DIR = Path(__file__).resolve().parents[1]


def _alembic_cfg(db_path: Path) -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path.as_posix()}")
    return cfg


def _seed_supplements(db: Session) -> dict[str, object]:
    vit_d = Nutrient(
        key="vitamin_d",
        name="Vitamin D",
        unit="ug",
        category="vitamin",
        usda_nutrient_id=1114,
        fda_daily_value=20.0,
    )
    mag = Nutrient(
        key="magnesium",
        name="Magnesium",
        unit="mg",
        category="mineral",
        usda_nutrient_id=1090,
        fda_daily_value=420.0,
    )
    omega = Nutrient(
        key="omega_3_epa",
        name="Omega-3 EPA",
        unit="mg",
        category="lipid",
        fda_daily_value=None,
    )
    db.add_all([vit_d, mag, omega])
    db.commit()

    d3 = Food(
        owner_user_id=None,
        source="custom",
        name="Vitamin D3 Softgel",
        brand="Pure",
        basis_unit="serving",
        basis_amount=1.0,
        serving_description="1 softgel",
        calories_kcal=0.0,
        protein_g=0.0,
        carbs_g=0.0,
        fat_g=0.0,
    )
    mag_cap = Food(
        owner_user_id=None,
        source="custom",
        name="Magnesium Glycinate",
        brand="Thorne",
        basis_unit="serving",
        basis_amount=1.0,
        serving_description="1 capsule",
        calories_kcal=5.0,
        protein_g=0.0,
        carbs_g=0.0,
        fat_g=0.0,
    )
    db.add_all([d3, mag_cap])
    db.flush()

    db.add_all(
        [
            FoodNutrient(food_id=d3.id, nutrient_id=vit_d.id, amount_per_basis=50.0),  # 250% DV
            FoodNutrient(food_id=d3.id, nutrient_id=omega.id, amount_per_basis=100.0),
            FoodNutrient(food_id=mag_cap.id, nutrient_id=mag.id, amount_per_basis=210.0),  # 50% DV
        ]
    )
    db.commit()
    db.refresh(d3)
    db.refresh(mag_cap)
    return {"d3": d3, "mag": mag_cap}


def test_supplement_slot_logging_updates_diary_and_micronutrients(
    auth_client, db_session: Session
) -> None:
    client = auth_client()
    items = _seed_supplements(db_session)
    d3: Food = items["d3"]  # type: ignore[assignment]
    today = date.today().isoformat()

    log_resp = client.post(
        "/api/logs",
        json={
            "log_date": today,
            "meal_slot": "supplement",
            "food_id": d3.id,
            "quantity": 1,
            "unit_type": "serving",
        },
    )
    assert log_resp.status_code == 201, log_resp.text
    assert log_resp.json()["meal_slot"] == "supplement"

    diary = client.get(f"/api/logs?date={today}")
    assert diary.status_code == 200, diary.text
    data = diary.json()
    assert len(data["meals"]["supplement"]) == 1
    assert data["meals"]["supplement"][0]["food_name_snapshot"] == "Vitamin D3 Softgel"

    micros = {m["key"]: m for m in data["micronutrients"]}
    assert micros["vitamin_d"]["total_amount"] == pytest.approx(50.0)
    assert micros["vitamin_d"]["percent_dv"] == pytest.approx(250.0)


def test_supplement_stack_crud_upsert_log_skip_duplicates_and_isolation(
    client: TestClient, db_session: Session
) -> None:
    items = _seed_supplements(db_session)
    d3: Food = items["d3"]  # type: ignore[assignment]
    mag: Food = items["mag"]  # type: ignore[assignment]

    # Auth required
    assert client.get("/api/supplements/stack").status_code == 401

    # Register Alice
    r_a = client.post(
        "/api/auth/register",
        json={"email": "alice_supp@example.com", "display_name": "Alice", "password": "password123"},
    )
    assert r_a.status_code == 201

    assert client.get("/api/supplements/stack").json() == []

    # Add D3 (qty 1) and Magnesium (qty 1)
    s1 = client.post(
        "/api/supplements/stack",
        json={"food_id": d3.id, "quantity": 1, "unit_type": "serving"},
    )
    assert s1.status_code == 200, s1.text
    d3_item = s1.json()
    assert d3_item["micronutrient_count"] == 2
    assert d3_item["top_nutrients"][0] == "Vitamin D 250% DV"

    s2 = client.post(
        "/api/supplements/stack",
        json={"food_id": mag.id, "quantity": 1, "unit_type": "serving"},
    )
    assert s2.status_code == 200, s2.text
    mag_item = s2.json()
    assert mag_item["calories_kcal"] == pytest.approx(5.0)

    # Upsert Magnesium to qty 2 -> updates same row id, scales calories & top nutrient
    s2_upd = client.post(
        "/api/supplements/stack",
        json={"food_id": mag.id, "quantity": 2, "unit_type": "serving"},
    )
    assert s2_upd.status_code == 200
    assert s2_upd.json()["id"] == mag_item["id"]
    assert s2_upd.json()["quantity"] == pytest.approx(2.0)
    assert s2_upd.json()["calories_kcal"] == pytest.approx(10.0)
    assert s2_upd.json()["top_nutrients"][0] == "Magnesium 100% DV"

    stack = client.get("/api/supplements/stack").json()
    assert [i["food_id"] for i in stack] == [d3.id, mag.id]

    today = date.today().isoformat()
    # First log: logs both (2, 0)
    log1 = client.post(
        "/api/supplements/stack/log",
        json={"log_date": today, "skip_already_logged": True},
    )
    assert log1.status_code == 200, log1.text
    assert log1.json()["logged_count"] == 2
    assert log1.json()["skipped_count"] == 0
    assert len(log1.json()["entries"]) == 2
    assert all(e["meal_slot"] == "supplement" for e in log1.json()["entries"])

    # Second log with skip_already_logged=True: skips both (0, 2)
    log2 = client.post(
        "/api/supplements/stack/log",
        json={"log_date": today, "skip_already_logged": True},
    )
    assert log2.status_code == 200
    assert log2.json()["logged_count"] == 0
    assert log2.json()["skipped_count"] == 2
    assert log2.json()["entries"] == []

    # Third log with skip_already_logged=False: logs both again (2, 0)
    log3 = client.post(
        "/api/supplements/stack/log",
        json={"log_date": today, "skip_already_logged": False},
    )
    assert log3.status_code == 200
    assert log3.json()["logged_count"] == 2
    assert log3.json()["skipped_count"] == 0

    # Register Bob -> isolated stack, 404 deleting Alice's item
    r_b = client.post(
        "/api/auth/register",
        json={"email": "bob_supp@example.com", "display_name": "Bob", "password": "password123"},
    )
    assert r_b.status_code == 201
    assert client.get("/api/supplements/stack").json() == []
    assert client.delete(f"/api/supplements/stack/{d3_item['id']}").status_code == 404

    # Alice deletes her D3 stack item
    assert (
        client.post(
            "/api/auth/login",
            json={"email": "alice_supp@example.com", "password": "password123"},
        ).status_code
        == 200
    )
    assert client.delete(f"/api/supplements/stack/{d3_item['id']}").status_code == 204
    remaining = client.get("/api/supplements/stack").json()
    assert [i["food_id"] for i in remaining] == [mag.id]


def test_legacy_food_logs_auto_upgrade_via_init_db(tmp_path: Path) -> None:
    db_path = tmp_path / "legacy_0006.db"
    cfg = _alembic_cfg(db_path)
    command.upgrade(cfg, "0006_user_goal_plan")

    conn = sqlite3.connect(db_path)
    try:
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute(
            "INSERT INTO users (email, display_name, password_hash, is_admin, unit_system, created_at) "
            "VALUES ('u@example.com', 'U', 'hash', 1, 'imperial', '2026-01-01T00:00:00+00:00')"
        )
        conn.execute(
            "INSERT INTO food_logs (user_id, log_date, meal_slot, food_id, food_name_snapshot, "
            "quantity, unit_label, resolved_grams, basis_factor, calories_kcal, protein_g, carbs_g, "
            "fat_g, micronutrients_json, created_at) "
            "VALUES (1, '2026-01-01', 'lunch', NULL, 'Old Meal', 1.0, '1 serving', NULL, 1.0, "
            "300.0, 20.0, 30.0, 10.0, '{}', '2026-01-01T12:00:00+00:00')"
        )
        conn.commit()
    finally:
        conn.close()

    eng = create_engine_for_path(db_path)
    try:
        init_db(target_engine=eng)
        init_db(target_engine=eng)  # idempotent
    finally:
        eng.dispose()

    conn = sqlite3.connect(db_path)
    try:
        conn.execute("PRAGMA foreign_keys=ON")
        rows = conn.execute("SELECT meal_slot, food_name_snapshot FROM food_logs").fetchall()
        assert rows == [("lunch", "Old Meal")]

        conn.execute(
            "INSERT INTO food_logs (user_id, log_date, meal_slot, food_id, food_name_snapshot, "
            "quantity, unit_label, resolved_grams, basis_factor, calories_kcal, protein_g, carbs_g, "
            "fat_g, micronutrients_json, created_at) "
            "VALUES (1, '2026-01-01', 'supplement', NULL, 'Vitamin C', 1.0, '1 serving', NULL, 1.0, "
            "0.0, 0.0, 0.0, 0.0, '{}', '2026-01-01T12:05:00+00:00')"
        )
        conn.commit()
        count = conn.execute("SELECT COUNT(*) FROM food_logs").fetchone()[0]
        assert count == 2
        tables = {
            r[0]
            for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        assert "daily_supplement_stack" in tables
    finally:
        conn.close()


def test_alembic_0007_round_trip(tmp_path: Path) -> None:
    db_path = tmp_path / "mig_0007.db"
    cfg = _alembic_cfg(db_path)
    command.upgrade(cfg, "0006_user_goal_plan")
    command.upgrade(cfg, "0007_supplements_slot_and_daily_stack")

    conn = sqlite3.connect(db_path)
    try:
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute(
            "INSERT INTO users (email, display_name, password_hash, is_admin, unit_system, created_at) "
            "VALUES ('m@example.com', 'M', 'hash', 1, 'imperial', '2026-01-01T00:00:00+00:00')"
        )
        conn.execute(
            "INSERT INTO food_logs (user_id, log_date, meal_slot, food_id, food_name_snapshot, "
            "quantity, unit_label, resolved_grams, basis_factor, calories_kcal, protein_g, carbs_g, "
            "fat_g, micronutrients_json, created_at) "
            "VALUES (1, '2026-01-01', 'supplement', NULL, 'Zinc', 1.0, '1 serving', NULL, 1.0, "
            "0.0, 0.0, 0.0, 0.0, '{}', '2026-01-01T12:00:00+00:00')"
        )
        conn.commit()
    finally:
        conn.close()

    command.downgrade(cfg, "0006_user_goal_plan")
    conn = sqlite3.connect(db_path)
    try:
        tables = {
            r[0]
            for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        assert "daily_supplement_stack" not in tables
        remaining = conn.execute("SELECT COUNT(*) FROM food_logs").fetchone()[0]
        assert remaining == 0
    finally:
        conn.close()

    command.upgrade(cfg, "0007_supplements_slot_and_daily_stack")
    conn = sqlite3.connect(db_path)
    try:
        tables = {
            r[0]
            for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        assert "daily_supplement_stack" in tables
    finally:
        conn.close()
