from __future__ import annotations

from datetime import date, timedelta

import pytest
from sqlalchemy.orm import Session

from app.models.food import Food
from app.services.profile import KCAL_PER_KG


def _setup_profile_and_food(
    client,
    db_session: Session,
    *,
    kcal_per_serving: float,
    goal_weight_kg: float = 75.0,
) -> Food:
    today = date.today()
    prof_resp = client.put(
        "/api/profile/body",
        json={
            "sex": "male",
            "birth_year": today.year - 35,
            "height_cm": 180.0,
            "activity_level": "moderate",
            "goal_weight_kg": goal_weight_kg,
            "goal_type": "lose",
            "pace_kg_per_month": 2.0,
        },
    )
    assert prof_resp.status_code == 200, prof_resp.text

    food = Food(
        owner_user_id=None,
        source="custom",
        name="Daily Intake Meal",
        basis_unit="serving",
        basis_amount=1.0,
        calories_kcal=kcal_per_serving,
        protein_g=140.0,
        carbs_g=180.0,
        fat_g=60.0,
    )
    db_session.add(food)
    db_session.commit()
    db_session.refresh(food)
    return food


def _seed_series(
    client,
    food: Food | None,
    *,
    days: int,
    start_kg: float,
    slope_kg_per_day: float,
    skip_food_days: set[int] | None = None,
) -> None:
    today = date.today()
    start_day = today - timedelta(days=days - 1)
    for idx in range(days):
        d = (start_day + timedelta(days=idx)).isoformat()
        w = round(start_kg + slope_kg_per_day * idx, 3)
        assert client.post("/api/weight", json={"log_date": d, "weight_kg": w}).status_code == 200
        if food is not None and idx not in (skip_food_days or set()):
            assert (
                client.post(
                    "/api/logs",
                    json={
                        "log_date": d,
                        "meal_slot": "lunch",
                        "food_id": food.id,
                        "quantity": 1,
                        "unit_type": "serving",
                    },
                ).status_code
                == 201
            )


def test_weight_prediction_insufficient_data(auth_client) -> None:
    client = auth_client()

    h0 = client.get("/api/weight?days=90").json()
    p0 = h0["prediction"]
    assert p0["confidence"] == "insufficient"
    assert p0["behavior_status"] == "insufficient_data"
    assert p0["weight_entries_count"] == 0
    assert p0["trajectory"] == []

    today = date.today().isoformat()
    client.post("/api/weight", json={"log_date": today, "weight_kg": 80.0})
    h1 = client.get("/api/weight?days=90").json()
    p1 = h1["prediction"]
    assert p1["confidence"] == "insufficient"
    assert p1["behavior_status"] == "insufficient_data"
    assert p1["weight_entries_count"] == 1
    assert p1["current_trend_weight_kg"] == pytest.approx(80.0)


def test_weight_prediction_on_track_with_500_kcal_deficit(
    auth_client, db_session: Session
) -> None:
    client = auth_client()
    # Seed baseline weight first so compute_body_metrics produces formula_tdee_kcal
    today = date.today()
    _seed_series(client, None, days=16, start_kg=85.0, slope_kg_per_day=-500.0 / KCAL_PER_KG)

    prof = client.put(
        "/api/profile/body",
        json={
            "sex": "male",
            "birth_year": today.year - 35,
            "height_cm": 180.0,
            "activity_level": "moderate",
            "goal_weight_kg": 78.0,
            "goal_type": "lose",
            "pace_kg_per_month": 2.0,
        },
    ).json()
    formula_tdee = prof["computed"]["tdee_kcal"]
    assert formula_tdee is not None

    intake_kcal = formula_tdee - 500.0
    food = Food(
        owner_user_id=None,
        source="custom",
        name="Exact Deficit Day",
        basis_unit="serving",
        basis_amount=1.0,
        calories_kcal=intake_kcal,
        protein_g=140.0,
        carbs_g=180.0,
        fat_g=60.0,
    )
    db_session.add(food)
    db_session.commit()
    db_session.refresh(food)

    start_day = today - timedelta(days=15)
    for idx in range(16):
        d = (start_day + timedelta(days=idx)).isoformat()
        client.post(
            "/api/logs",
            json={
                "log_date": d,
                "meal_slot": "dinner",
                "food_id": food.id,
                "quantity": 1,
                "unit_type": "serving",
            },
        )

    pred = client.get("/api/weight?days=90").json()["prediction"]
    assert pred["confidence"] == "high"
    assert pred["predicted_basis"] == "calories"
    assert pred["behavior_status"] == "on_track"
    assert pred["actual_rate_kg_per_week"] == pytest.approx(-0.45, abs=0.1)
    assert pred["predicted_rate_kg_per_week"] == pytest.approx(-0.45, abs=0.05)
    assert pred["projected_months_to_goal"] is not None
    assert pred["projected_goal_date"] is not None
    assert pred["planned_goal_date"] is not None
    assert len(pred["trajectory"]) == 16 + 4  # 16 historical + 4 future (+7,+14,+21,+30d)


def test_weight_prediction_ahead_and_slower_tdee_variance(
    client, db_session: Session
) -> None:
    # User A: ahead of pace -> positive tdee_variance_kcal
    r_a = client.post(
        "/api/auth/register",
        json={"email": "ahead@example.com", "display_name": "Ahead", "password": "password123"},
    )
    assert r_a.status_code == 201
    today = date.today()
    _seed_series(client, None, days=15, start_kg=85.0, slope_kg_per_day=-0.12)  # -0.84 kg/wk
    prof_a = client.put(
        "/api/profile/body",
        json={
            "sex": "male",
            "birth_year": today.year - 35,
            "height_cm": 180.0,
            "activity_level": "moderate",
            "goal_weight_kg": 75.0,
            "goal_type": "lose",
            "pace_kg_per_month": 2.0,
        },
    ).json()
    tdee_a = prof_a["computed"]["tdee_kcal"]
    food_a = Food(
        owner_user_id=None,
        source="custom",
        name="Ahead Meal",
        basis_unit="serving",
        basis_amount=1.0,
        calories_kcal=tdee_a - 300.0,  # predicts only ~-0.27 kg/wk, actual is much faster!
        protein_g=140.0,
        carbs_g=150.0,
        fat_g=60.0,
    )
    db_session.add(food_a)
    db_session.commit()
    db_session.refresh(food_a)
    start_day = today - timedelta(days=14)
    for idx in range(15):
        client.post(
            "/api/logs",
            json={
                "log_date": (start_day + timedelta(days=idx)).isoformat(),
                "meal_slot": "lunch",
                "food_id": food_a.id,
                "quantity": 1,
                "unit_type": "serving",
            },
        )
    pred_a = client.get("/api/weight?days=90").json()["prediction"]
    assert pred_a["behavior_status"] == "ahead"
    assert pred_a["tdee_variance_kcal"] is not None and pred_a["tdee_variance_kcal"] > 200

    # User B: slower than predicted -> negative tdee_variance_kcal
    r_b = client.post(
        "/api/auth/register",
        json={"email": "slower@example.com", "display_name": "Slower", "password": "password123"},
    )
    assert r_b.status_code == 201
    _seed_series(client, None, days=15, start_kg=85.0, slope_kg_per_day=-0.02)  # -0.14 kg/wk
    prof_b = client.put(
        "/api/profile/body",
        json={
            "sex": "male",
            "birth_year": today.year - 35,
            "height_cm": 180.0,
            "activity_level": "moderate",
            "goal_weight_kg": 75.0,
            "goal_type": "lose",
            "pace_kg_per_month": 2.0,
        },
    ).json()
    tdee_b = prof_b["computed"]["tdee_kcal"]
    food_b = Food(
        owner_user_id=None,
        source="custom",
        name="Slower Meal",
        basis_unit="serving",
        basis_amount=1.0,
        calories_kcal=tdee_b - 600.0,  # predicts ~-0.54 kg/wk, actual is slower!
        protein_g=140.0,
        carbs_g=150.0,
        fat_g=60.0,
    )
    db_session.add(food_b)
    db_session.commit()
    db_session.refresh(food_b)
    for idx in range(15):
        client.post(
            "/api/logs",
            json={
                "log_date": (start_day + timedelta(days=idx)).isoformat(),
                "meal_slot": "lunch",
                "food_id": food_b.id,
                "quantity": 1,
                "unit_type": "serving",
            },
        )
    pred_b = client.get("/api/weight?days=90").json()["prediction"]
    assert pred_b["behavior_status"] == "slower"
    assert pred_b["tdee_variance_kcal"] is not None and pred_b["tdee_variance_kcal"] < -200


def test_weight_prediction_counts_fasting_day_as_zero_kcal(
    auth_client, db_session: Session
) -> None:
    client = auth_client()
    today = date.today()
    food = _setup_profile_and_food(client, db_session, kcal_per_serving=2000.0)
    # 5 days of weigh-ins; 3 food days (2000 kcal) + 1 fasting day (0 kcal) => avg 1500 kcal across 4 days
    _seed_series(
        client,
        food,
        days=5,
        start_kg=80.0,
        slope_kg_per_day=-0.05,
        skip_food_days={2, 4},
    )
    fast_day = (today - timedelta(days=2)).isoformat()
    assert client.post("/api/fasting/day", json={"fast_date": fast_day, "enabled": True}).status_code == 200

    pred = client.get("/api/weight?days=90").json()["prediction"]
    assert pred["calorie_logged_days"] == 4
    assert pred["avg_daily_intake_kcal"] == pytest.approx(1500.0)


def test_weight_prediction_excludes_today_partial_log_and_formats_units(
    auth_client, db_session: Session
) -> None:
    client = auth_client()
    today = date.today()
    full_day = _setup_profile_and_food(client, db_session, kcal_per_serving=2000.0)
    breakfast = Food(
        owner_user_id=None,
        source="custom",
        name="Partial Breakfast",
        basis_unit="serving",
        basis_amount=1.0,
        calories_kcal=300.0,
        protein_g=20.0,
        carbs_g=30.0,
        fat_g=10.0,
    )
    db_session.add(breakfast)
    db_session.commit()
    db_session.refresh(breakfast)

    # 5 days of weigh-ins ending today; 4 completed days of 2000 kcal + partial 300 kcal today
    _seed_series(client, full_day, days=5, start_kg=82.0, slope_kg_per_day=-0.06, skip_food_days={4})
    assert (
        client.post(
            "/api/logs",
            json={
                "log_date": today.isoformat(),
                "meal_slot": "breakfast",
                "food_id": breakfast.id,
                "quantity": 1,
                "unit_type": "serving",
            },
        ).status_code
        == 201
    )

    # Default unit_system is imperial -> lb/wk in behavior_summary; today's 300 kcal excluded!
    pred_imp = client.get("/api/weight?days=90").json()["prediction"]
    assert pred_imp["calorie_logged_days"] == 4
    assert pred_imp["avg_daily_intake_kcal"] == pytest.approx(2000.0)
    assert "lb/wk" in pred_imp["behavior_summary"]
    assert "kg/wk" not in pred_imp["behavior_summary"]

    # Switch to metric -> kg/wk in behavior_summary
    assert client.patch("/api/auth/me", json={"unit_system": "metric"}).status_code == 200
    pred_met = client.get("/api/weight?days=90").json()["prediction"]
    assert "kg/wk" in pred_met["behavior_summary"]
    assert "lb/wk" not in pred_met["behavior_summary"]


def test_weight_prediction_insufficient_span_message(auth_client) -> None:
    client = auth_client()
    today = date.today()
    for offset, w in ((2, 80.5), (1, 80.2), (0, 80.0)):
        d = (today - timedelta(days=offset)).isoformat()
        assert client.post("/api/weight", json={"log_date": d, "weight_kg": w}).status_code == 200

    pred = client.get("/api/weight?days=90").json()["prediction"]
    assert pred["confidence"] == "insufficient"
    assert pred["behavior_status"] == "insufficient_data"
    assert (
        pred["behavior_summary"]
        == "3 weigh-ins logged across a 2-day span. Log a weigh-in in 1 more day to unlock trend predictions."
    )
