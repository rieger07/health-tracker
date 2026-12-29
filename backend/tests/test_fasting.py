from __future__ import annotations

import sqlite3
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models.food import Food

BACKEND_DIR = Path(__file__).resolve().parents[1]


def _alembic_cfg(db_path: Path) -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path.as_posix()}")
    return cfg


def test_fasting_lifecycle_validation_and_isolation(client: TestClient) -> None:
    assert client.get("/api/fasting").status_code == 401

    # Register Alice
    r_a = client.post(
        "/api/auth/register",
        json={"email": "alice_fast@example.com", "display_name": "Alice", "password": "password123"},
    )
    assert r_a.status_code == 201

    now = datetime.now(timezone.utc)

    # Future start time rejected (> 5 min)
    bad_start = client.post(
        "/api/fasting/start",
        json={"started_at": (now + timedelta(minutes=15)).isoformat(), "target_hours": 16},
    )
    assert bad_start.status_code == 400

    # Start a fast 18 hours ago (target 16h -> met_target=True)
    started_at = now - timedelta(hours=18)
    s_resp = client.post(
        "/api/fasting/start",
        json={"started_at": started_at.isoformat(), "target_hours": 16, "note": "16:8"},
    )
    assert s_resp.status_code == 200, s_resp.text
    fast = s_resp.json()
    assert fast["is_active"] is True
    assert fast["met_target"] is True
    assert fast["elapsed_hours"] == pytest.approx(18.0, abs=0.1)

    # Duplicate active fast rejected with 409
    dup = client.post("/api/fasting/start", json={"target_hours": 18})
    assert dup.status_code == 409

    # Register Bob -> isolated & 404 on Alice's fast
    r_b = client.post(
        "/api/auth/register",
        json={"email": "bob_fast@example.com", "display_name": "Bob", "password": "password123"},
    )
    assert r_b.status_code == 201
    bob_summary = client.get("/api/fasting").json()
    assert bob_summary["active_fast"] is None
    assert bob_summary["recent_fasts"] == []
    assert client.post(f"/api/fasting/{fast['id']}/end", json={}).status_code == 404
    assert client.put(f"/api/fasting/{fast['id']}", json={"target_hours": 12}).status_code == 404
    assert client.delete(f"/api/fasting/{fast['id']}").status_code == 404

    # Back to Alice
    assert (
        client.post(
            "/api/auth/login",
            json={"email": "alice_fast@example.com", "password": "password123"},
        ).status_code
        == 200
    )

    # End time <= start time rejected with 400
    bad_end = client.post(
        f"/api/fasting/{fast['id']}/end",
        json={"ended_at": (started_at - timedelta(minutes=1)).isoformat()},
    )
    assert bad_end.status_code == 400

    # End fast cleanly at 18h
    ended_at = started_at + timedelta(hours=18)
    end_resp = client.post(
        f"/api/fasting/{fast['id']}/end",
        json={"ended_at": ended_at.isoformat(), "note": "Felt great"},
    )
    assert end_resp.status_code == 200, end_resp.text
    ended = end_resp.json()
    assert ended["is_active"] is False
    assert ended["met_target"] is True
    assert ended["elapsed_hours"] == pytest.approx(18.0)
    assert ended["note"] == "Felt great"

    # Update target to 20h -> met_target becomes False
    upd = client.put(f"/api/fasting/{fast['id']}", json={"target_hours": 20.0})
    assert upd.status_code == 200
    assert upd.json()["met_target"] is False

    # Update target back to 16h and add a second completed 12h fast (target 16h)
    client.put(f"/api/fasting/{fast['id']}", json={"target_hours": 16.0})
    f2_start = now - timedelta(hours=40)
    f2 = client.post(
        "/api/fasting/start",
        json={"started_at": f2_start.isoformat(), "target_hours": 16},
    ).json()
    client.post(
        f"/api/fasting/{f2['id']}/end",
        json={"ended_at": (f2_start + timedelta(hours=12)).isoformat()},
    )

    summary = client.get("/api/fasting?days=30").json()
    assert summary["active_fast"] is None
    assert summary["completed_count"] == 2
    assert summary["target_met_count"] == 1
    assert summary["avg_duration_hours"] == pytest.approx(15.0)
    assert summary["longest_duration_hours"] == pytest.approx(18.0)

    # Delete second fast
    assert client.delete(f"/api/fasting/{f2['id']}").status_code == 204
    summary_after = client.get("/api/fasting?days=30").json()
    assert summary_after["completed_count"] == 1


def test_fasting_day_toggle_idempotent_and_stats_protection(
    auth_client, db_session: Session
) -> None:
    client = auth_client()
    today = date.today()
    d_minus_2 = today - timedelta(days=2)
    d_minus_1 = today - timedelta(days=1)

    # Toggle fasting day ON twice (idempotent) for d-1 (0-entry fasting day)
    t1 = client.post(
        "/api/fasting/day",
        json={"fast_date": d_minus_1.isoformat(), "enabled": True},
    )
    assert t1.status_code == 200
    assert t1.json()["fasting_days_count"] == 1
    assert d_minus_1.isoformat() in t1.json()["fasting_day_dates"]

    t2 = client.post(
        "/api/fasting/day",
        json={"fast_date": d_minus_1.isoformat(), "enabled": True},
    )
    assert t2.status_code == 200
    assert t2.json()["fasting_days_count"] == 1
    assert len(t2.json()["recent_fasts"]) == 1

    # Goals: 2000 kcal, 150g protein, 200g carbs, 65g fat, 28g fiber, 50g sugar, 2300mg sodium
    client.put(
        "/api/goals",
        json={
            "effective_from": d_minus_2.isoformat(),
            "calories_kcal": 2000,
            "protein_g": 150,
            "carbs_g": 200,
            "fat_g": 65,
            "fiber_g": 28,
            "sugar_g": 50,
            "sodium_mg": 2300,
        },
    )

    # Full hitting meal on d-2
    full_meal = Food(
        owner_user_id=None,
        source="custom",
        name="Balanced Day",
        basis_unit="serving",
        basis_amount=1.0,
        calories_kcal=1950.0,
        protein_g=150.0,
        carbs_g=180.0,
        fat_g=60.0,
        fiber_g=28.0,
        sugar_g=30.0,
        sodium_mg=1800.0,
    )
    # Coffee with splash of cream on today (marked as fasting day!)
    coffee = Food(
        owner_user_id=None,
        source="custom",
        name="Black Coffee + Cream",
        basis_unit="serving",
        basis_amount=1.0,
        calories_kcal=50.0,
        protein_g=0.5,
        carbs_g=1.0,
        fat_g=5.0,
        fiber_g=0.0,
        sugar_g=0.0,
        sodium_mg=10.0,
    )
    db_session.add_all([full_meal, coffee])
    db_session.commit()
    db_session.refresh(full_meal)
    db_session.refresh(coffee)

    assert (
        client.post(
            "/api/logs",
            json={
                "log_date": d_minus_2.isoformat(),
                "meal_slot": "lunch",
                "food_id": full_meal.id,
                "quantity": 1,
                "unit_type": "serving",
            },
        ).status_code
        == 201
    )
    assert (
        client.post(
            "/api/logs",
            json={
                "log_date": today.isoformat(),
                "meal_slot": "breakfast",
                "food_id": coffee.id,
                "quantity": 1,
                "unit_type": "serving",
            },
        ).status_code
        == 201
    )

    # Mark today as a fasting day too -> coffee-only day excluded from KPI penalties/averages!
    t_today = client.post(
        "/api/fasting/day",
        json={"fast_date": today.isoformat(), "enabled": True},
    )
    assert t_today.status_code == 200
    assert t_today.json()["fasting_days_count"] == 2

    stats = client.get("/api/logs/stats?days=7").json()
    # d-2 (logged) + d-1 (0-entry fasting day) + today (coffee fasting day) => 3-day streak!
    assert stats["logging_streak_days"] == 3
    assert stats["longest_streak_days"] == 3
    assert stats["logged_days"] == 2  # d-2 and today have FoodLog entries
    assert stats["fasting_days_count"] == 2  # d-1 and today
    # Only d-2 is scored -> 100% adherence and 1950 kcal avg (coffee excluded!)
    assert stats["overall_adherence_pct"] == pytest.approx(100.0)
    kpis = {k["key"]: k for k in stats["kpis"]}
    assert kpis["calories"]["daily_average"] == pytest.approx(1950.0)
    assert kpis["calories"]["logged_days"] == 1
    assert kpis["protein"]["daily_average"] == pytest.approx(150.0)
    assert kpis["protein"]["adherence_pct"] == pytest.approx(100.0)

    daily_by_date = {p["date"]: p for p in stats["daily"]}
    assert daily_by_date[d_minus_2.isoformat()]["is_fasting_day"] is False
    assert daily_by_date[today.isoformat()]["is_fasting_day"] is True

    # Toggle fasting day OFF for today removes standalone marker
    off = client.post(
        "/api/fasting/day",
        json={"fast_date": today.isoformat(), "enabled": False},
    )
    assert off.status_code == 200
    assert off.json()["fasting_days_count"] == 1
    assert today.isoformat() not in off.json()["fasting_day_dates"]


def test_fasting_visibility_toggle_default_and_update(auth_client) -> None:
    client = auth_client()
    prof = client.get("/api/profile/body")
    assert prof.status_code == 200
    vm = prof.json()["visible_metrics"]
    assert vm["fasting"] is True

    vm["fasting"] = False
    upd = client.put("/api/profile/body", json={"visible_metrics": vm})
    assert upd.status_code == 200
    assert upd.json()["visible_metrics"]["fasting"] is False


def test_alembic_0008_fasting_sessions_round_trip(tmp_path: Path) -> None:
    db_path = tmp_path / "mig_0008.db"
    cfg = _alembic_cfg(db_path)
    command.upgrade(cfg, "0007_supplements_slot_and_daily_stack")
    command.upgrade(cfg, "0008_fasting_sessions")

    conn = sqlite3.connect(db_path)
    try:
        tables = {
            r[0]
            for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        assert "fasting_sessions" in tables
    finally:
        conn.close()

    command.downgrade(cfg, "0007_supplements_slot_and_daily_stack")
    conn = sqlite3.connect(db_path)
    try:
        tables = {
            r[0]
            for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        assert "fasting_sessions" not in tables
    finally:
        conn.close()

    command.upgrade(cfg, "0008_fasting_sessions")
    conn = sqlite3.connect(db_path)
    try:
        tables = {
            r[0]
            for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        assert "fasting_sessions" in tables
    finally:
        conn.close()
