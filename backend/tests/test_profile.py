from __future__ import annotations

import math
from datetime import date
from pathlib import Path

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import inspect, text
from sqlalchemy.orm import Session

from app.database import create_engine_for_path
from app.models.log import WeightLog
from app.schemas.profile import DEFAULT_VISIBLE_METRICS


def _register(client: TestClient, email: str, name: str) -> dict:
    resp = client.post(
        "/api/auth/register",
        json={"email": email, "display_name": name, "password": "strongpassword123"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def _login(client: TestClient, email: str) -> dict:
    resp = client.post(
        "/api/auth/login",
        json={"email": email, "password": "strongpassword123"},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_body_profile_defaults_and_auth(client: TestClient) -> None:
    assert client.get("/api/profile/body").status_code == 401
    assert client.put("/api/profile/body", json={}).status_code == 401

    _register(client, "defaults@example.com", "Defaults")
    resp = client.get("/api/profile/body")
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["height_cm"] is None
    assert data["birth_year"] is None
    assert data["sex"] == "unspecified"
    assert data["activity_level"] == "moderate"
    assert data["visible_metrics"] == DEFAULT_VISIBLE_METRICS
    assert data["computed"]["bmi"] is None
    assert data["computed"]["bmr_kcal"] is None
    assert data["computed"]["tdee_kcal"] is None
    assert data["computed"]["body_fat_pct"] is None
    assert data["computed"]["lean_mass_kg"] is None


def test_computed_metrics_male_female_unspecified(
    client: TestClient,
    db_session: Session,
) -> None:
    user = _register(client, "metrics@example.com", "Metrics User")
    db_session.add(
        WeightLog(
            user_id=user["id"],
            log_date=date.today(),
            weight_kg=80.0,
        )
    )
    db_session.commit()

    # Unspecified sex -> neutral Mifflin-St Jeor estimate + note, no BF%
    birth_year = date.today().year - 30
    resp_unspec = client.put(
        "/api/profile/body",
        json={
            "height_cm": 180.0,
            "birth_year": birth_year,
            "sex": "unspecified",
            "activity_level": "moderate",
            "goal_weight_kg": 75.0,
            "waist_cm": 86.0,
            "neck_cm": 39.0,
        },
    )
    assert resp_unspec.status_code == 200, resp_unspec.text
    c = resp_unspec.json()["computed"]
    expected_base = 10.0 * 80.0 + 6.25 * 180.0 - 5.0 * 30
    assert c["bmi"] == 24.7
    assert c["bmi_category"] == "Normal"
    assert c["bmr_kcal"] == round(expected_base - 78.0, 0)
    assert c["bmr_note"] == "Neutral estimate (sex not set)"
    assert c["tdee_kcal"] == round(c["bmr_kcal"] * 1.55, 0)
    assert c["calorie_goal_vs_tdee"] == round(2000.0 - c["tdee_kcal"], 0)
    assert c["goal_weight_delta_kg"] == 5.0
    assert c["waist_to_height_ratio"] == round(86.0 / 180.0, 2)
    assert c["whtr_category"] == "Healthy"
    assert c["body_fat_pct"] is None
    assert c["protein_goal_g_per_kg"] == round(150.0 / 80.0, 2)
    assert c["protein_goal_g_per_lb"] == round(150.0 / (80.0 * 2.2046226218), 2)

    # Male US Navy BF% + lean mass
    resp_male = client.put(
        "/api/profile/body",
        json={"sex": "male", "activity_level": "active"},
    )
    assert resp_male.status_code == 200
    cm = resp_male.json()["computed"]
    expected_male_bmr = round(expected_base + 5.0, 0)
    assert cm["bmr_kcal"] == expected_male_bmr
    assert cm["bmr_note"] is None
    assert cm["tdee_kcal"] == round(expected_male_bmr * 1.725, 0)
    expected_male_bf = round(
        495.0
        / (
            1.0324
            - 0.19077 * math.log10(86.0 - 39.0)
            + 0.15456 * math.log10(180.0)
        )
        - 450.0,
        1,
    )
    assert cm["body_fat_pct"] == expected_male_bf
    assert cm["lean_mass_kg"] == round(80.0 * (1.0 - expected_male_bf / 100.0), 2)

    # Guard: waist <= neck yields None BF% instead of math domain error
    resp_invalid_bf = client.put(
        "/api/profile/body",
        json={"waist_cm": 38.0, "neck_cm": 40.0},
    )
    assert resp_invalid_bf.status_code == 200
    assert resp_invalid_bf.json()["computed"]["body_fat_pct"] is None
    assert resp_invalid_bf.json()["computed"]["lean_mass_kg"] is None

    # Female US Navy BF%
    resp_female = client.put(
        "/api/profile/body",
        json={
            "sex": "female",
            "waist_cm": 74.0,
            "neck_cm": 34.0,
            "hip_cm": 98.0,
            "activity_level": "light",
        },
    )
    assert resp_female.status_code == 200
    cf = resp_female.json()["computed"]
    expected_female_bf = round(
        495.0
        / (
            1.29579
            - 0.35004 * math.log10(74.0 + 98.0 - 34.0)
            + 0.22100 * math.log10(180.0)
        )
        - 450.0,
        1,
    )
    assert cf["bmr_kcal"] == round(expected_base - 161.0, 0)
    assert cf["body_fat_pct"] == expected_female_bf
    assert cf["lean_mass_kg"] == round(80.0 * (1.0 - expected_female_bf / 100.0), 2)


def test_partial_toggle_null_clear_and_isolation(client: TestClient) -> None:
    _register(client, "alice@example.com", "Alice")
    _register(client, "bob@example.com", "Bob")

    _login(client, "alice@example.com")
    initial = client.put(
        "/api/profile/body",
        json={
            "height_cm": 170.0,
            "waist_cm": 80.0,
            "visible_metrics": {"bmi": False, "unknown_key": False},
        },
    )
    assert initial.status_code == 200
    init_data = initial.json()
    assert init_data["height_cm"] == 170.0
    assert init_data["visible_metrics"]["bmi"] is False
    assert init_data["visible_metrics"]["bmr"] is True
    assert "unknown_key" not in init_data["visible_metrics"]

    # Partial toggle preserves height_cm and previous visible_metrics flags
    toggled = client.put(
        "/api/profile/body",
        json={"visible_metrics": {"tdee": False}},
    )
    assert toggled.status_code == 200
    toggled_data = toggled.json()
    assert toggled_data["height_cm"] == 170.0
    assert toggled_data["waist_cm"] == 80.0
    assert toggled_data["visible_metrics"]["bmi"] is False
    assert toggled_data["visible_metrics"]["tdee"] is False
    assert toggled_data["visible_metrics"]["bmr"] is True

    # Explicit null clears measurement while keeping height_cm
    cleared = client.put("/api/profile/body", json={"waist_cm": None})
    assert cleared.status_code == 200
    assert cleared.json()["waist_cm"] is None
    assert cleared.json()["height_cm"] == 170.0

    # Bob's profile is completely isolated
    _login(client, "bob@example.com")
    bob = client.get("/api/profile/body").json()
    assert bob["height_cm"] is None
    assert bob["visible_metrics"]["bmi"] is True
    assert bob["visible_metrics"]["tdee"] is True


def test_alembic_0005_user_body_profile_round_trip(tmp_path: Path) -> None:
    db_path = tmp_path / "alembic_0005.db"
    backend_dir = Path(__file__).resolve().parents[1]
    alembic_cfg = Config(str(backend_dir / "alembic.ini"))
    alembic_cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    alembic_cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path.as_posix()}")

    command.upgrade(alembic_cfg, "0004_recipe_tags_and_food_images")
    engine = create_engine_for_path(db_path)
    try:
        assert "user_body_profile" not in inspect(engine).get_table_names()

        command.upgrade(alembic_cfg, "0005_user_body_profile")
        assert "user_body_profile" in inspect(engine).get_table_names()
        indexes = {
            idx["name"] for idx in inspect(engine).get_indexes("user_body_profile")
        }
        assert "ix_user_body_profile_user_id" in indexes

        with engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO users (email, display_name, password_hash, is_admin, unit_system, created_at) "
                    "VALUES ('bp@example.com', 'BP', 'hash', 0, 'imperial', '2026-01-01T00:00:00Z')"
                )
            )
            uid = conn.execute(text("SELECT id FROM users")).scalar_one()
            try:
                conn.execute(
                    text(
                        "INSERT INTO user_body_profile (user_id, sex, updated_at) "
                        "VALUES (:uid, 'invalid', '2026-01-01T00:00:00Z')"
                    ),
                    {"uid": uid},
                )
            except Exception:
                pass
            else:
                raise AssertionError("sex check constraint did not fire")

        command.downgrade(alembic_cfg, "0004_recipe_tags_and_food_images")
        assert "user_body_profile" not in inspect(engine).get_table_names()

        command.upgrade(alembic_cfg, "0005_user_body_profile")
        assert "user_body_profile" in inspect(engine).get_table_names()
    finally:
        engine.dispose()


def test_goal_plan_missing_inputs_and_apply_400(client: TestClient) -> None:
    _register(client, "plan_missing@example.com", "Plan Missing")

    body = client.get("/api/profile/body").json()
    plan = body["goal_plan"]
    assert plan["goal_type"] == "maintain"
    assert plan["pace_kg_per_month"] == 0.0
    assert plan["pace_lb_per_month"] == 0.0
    assert plan["macro_preset"] == "balanced"
    assert plan["auto_sync_goals"] is False
    rec = plan["recommended"]
    assert rec["available"] is False
    assert set(rec["missing_inputs"]) == {"weight", "height", "birth_year"}

    apply_resp = client.post("/api/profile/body/apply-goals")
    assert apply_resp.status_code == 400


def test_goal_plan_paces_floors_warnings_macros_and_eta(
    client: TestClient,
    db_session: Session,
) -> None:
    from datetime import timedelta
    from app.services.profile import KG_TO_LB, KCAL_PER_KG, DAYS_PER_MONTH

    user = _register(client, "planner@example.com", "Planner")
    db_session.add(
        WeightLog(
            user_id=user["id"],
            log_date=date.today(),
            weight_kg=90.0,
        )
    )
    db_session.commit()

    birth_year = date.today().year - 30
    base_resp = client.put(
        "/api/profile/body",
        json={
            "height_cm": 180.0,
            "birth_year": birth_year,
            "sex": "male",
            "activity_level": "moderate",
            "goal_weight_kg": 80.0,
            "goal_type": "maintain",
            "macro_preset": "balanced",
        },
    )
    assert base_resp.status_code == 200
    base = base_resp.json()
    tdee = base["computed"]["tdee_kcal"]
    rec_maint = base["goal_plan"]["recommended"]
    assert rec_maint["available"] is True
    assert rec_maint["daily_calorie_delta"] == 0.0
    assert rec_maint["calories_kcal"] == max(1500.0, round(tdee / 10.0) * 10.0)
    assert rec_maint["estimated_months_to_goal"] is None

    # Lose 4 lb/month
    pace_lose_kg = 4.0 / KG_TO_LB
    lose_resp = client.put(
        "/api/profile/body",
        json={
            "goal_type": "lose",
            "pace_kg_per_month": pace_lose_kg,
            "macro_preset": "balanced",
        },
    )
    assert lose_resp.status_code == 200
    lose_plan = lose_resp.json()["goal_plan"]
    assert lose_plan["pace_lb_per_month"] == round(pace_lose_kg * KG_TO_LB, 2)
    rec_lose = lose_plan["recommended"]
    expected_delta = round(-((pace_lose_kg * KCAL_PER_KG) / DAYS_PER_MONTH), 0)
    assert rec_lose["daily_calorie_delta"] == expected_delta
    assert rec_lose["calories_kcal"] == max(
        1500.0, round((tdee + expected_delta) / 10.0) * 10.0
    )
    assert rec_lose["warning"] is None
    # Protein uses goal_weight_kg (80 kg) instead of latest_weight_kg (90 kg)
    expected_p = round(
        max(
            0.20 * rec_lose["calories_kcal"],
            min(0.35 * rec_lose["calories_kcal"], 80.0 * 1.6 * 4.0),
        )
        / 4.0,
        0,
    )
    assert rec_lose["protein_g"] == expected_p
    expected_months = (90.0 - 80.0) / pace_lose_kg
    assert rec_lose["estimated_months_to_goal"] == round(expected_months, 1)
    assert rec_lose["estimated_goal_date"] == (
        date.today() + timedelta(days=int(round(expected_months * DAYS_PER_MONTH)))
    ).isoformat()

    # Keep stored pace when switching back to maintain without passing pace
    maint_again = client.put("/api/profile/body", json={"goal_type": "maintain"}).json()
    assert maint_again["goal_plan"]["pace_kg_per_month"] == pace_lose_kg
    assert maint_again["goal_plan"]["recommended"]["daily_calorie_delta"] == 0.0

    # High protein preset
    hp_rec = client.put(
        "/api/profile/body",
        json={"goal_type": "lose", "macro_preset": "high_protein"},
    ).json()["goal_plan"]["recommended"]
    assert hp_rec["protein_g"] >= rec_lose["protein_g"]

    # Low carb preset caps carbs at 100g
    lc_rec = client.put(
        "/api/profile/body",
        json={"goal_type": "lose", "macro_preset": "low_carb"},
    ).json()["goal_plan"]["recommended"]
    assert lc_rec["carbs_g"] <= 100.0

    # Gain 2 lb/month with aggressive warning check later
    pace_gain_kg = 2.0 / KG_TO_LB
    gain_rec = client.put(
        "/api/profile/body",
        json={
            "goal_type": "gain",
            "pace_kg_per_month": pace_gain_kg,
            "goal_weight_kg": 96.0,
            "macro_preset": "balanced",
        },
    ).json()["goal_plan"]["recommended"]
    assert gain_rec["daily_calorie_delta"] > 0
    assert gain_rec["calories_kcal"] > tdee
    assert gain_rec["estimated_goal_date"] is not None

    # Aggressive gain surplus warning (> 750 kcal/day)
    agg_gain_rec = client.put(
        "/api/profile/body",
        json={"goal_type": "gain", "pace_kg_per_month": 8.0},
    ).json()["goal_plan"]["recommended"]
    assert agg_gain_rec["warning"] is not None

    # Aggressive loss deficit + safety floor clamping (female -> 1200 kcal floor)
    floor_rec = client.put(
        "/api/profile/body",
        json={
            "sex": "female",
            "activity_level": "sedentary",
            "goal_type": "lose",
            "pace_kg_per_month": 8.0,
        },
    ).json()["goal_plan"]["recommended"]
    assert floor_rec["calorie_floor_applied"] is True
    assert floor_rec["calories_kcal"] == 1200.0
    assert floor_rec["warning"] is not None

    # Aggressive deficit without hitting floor (> 1000 kcal/day)
    agg_lose_rec = client.put(
        "/api/profile/body",
        json={
            "sex": "male",
            "activity_level": "very_active",
            "goal_type": "lose",
            "pace_kg_per_month": 5.0,
        },
    ).json()["goal_plan"]["recommended"]
    assert agg_lose_rec["calorie_floor_applied"] is False
    assert agg_lose_rec["daily_calorie_delta"] < -1000.0
    assert agg_lose_rec["warning"] is not None

    # Custom preset preserves active goal macro ratios
    client.put(
        "/api/goals",
        json={
            "calories_kcal": 2000,
            "protein_g": 200,  # 40%
            "carbs_g": 100,    # 20%
            "fat_g": 88.8889,  # 40%
            "fiber_g": 30,
            "sugar_g": 33,
            "sodium_mg": 1800,
        },
    )
    custom_rec = client.put(
        "/api/profile/body",
        json={
            "goal_type": "maintain",
            "macro_preset": "custom",
        },
    ).json()["goal_plan"]["recommended"]
    total_macro_kcal = (
        custom_rec["protein_g"] * 4.0
        + custom_rec["carbs_g"] * 4.0
        + custom_rec["fat_g"] * 9.0
    )
    assert abs((custom_rec["protein_g"] * 4.0) / total_macro_kcal - 0.40) < 0.02
    assert abs((custom_rec["carbs_g"] * 4.0) / total_macro_kcal - 0.20) < 0.02

    # Apply goals preserves sugar_g and sodium_mg
    applied = client.post("/api/profile/body/apply-goals")
    assert applied.status_code == 200, applied.text
    applied_data = applied.json()
    assert applied_data["calories_kcal"] == custom_rec["calories_kcal"]
    assert applied_data["sugar_g"] == 33.0
    assert applied_data["sodium_mg"] == 1800.0


def test_auto_sync_goals_on_profile_and_weight_update(
    client: TestClient,
) -> None:
    _register(client, "autosync@example.com", "AutoSync")
    birth_year = date.today().year - 28

    # Log initial weight via API
    w1 = client.post(
        "/api/weight",
        json={"log_date": date.today().isoformat(), "weight_kg": 85.0},
    )
    assert w1.status_code == 200

    # Enable auto_sync_goals on profile PUT -> updates today's UserGoal immediately
    prof = client.put(
        "/api/profile/body",
        json={
            "height_cm": 178.0,
            "birth_year": birth_year,
            "sex": "male",
            "activity_level": "moderate",
            "goal_type": "lose",
            "pace_kg_per_month": 2.0,
            "macro_preset": "high_protein",
            "auto_sync_goals": True,
        },
    )
    assert prof.status_code == 200
    rec_1 = prof.json()["goal_plan"]["recommended"]
    goals_1 = client.get("/api/goals").json()
    assert goals_1["calories_kcal"] == rec_1["calories_kcal"]
    assert goals_1["protein_g"] == rec_1["protein_g"]

    # Logging a lower weight automatically recalculates and syncs goals
    w2 = client.post(
        "/api/weight",
        json={"log_date": date.today().isoformat(), "weight_kg": 75.0},
    )
    assert w2.status_code == 200
    rec_2 = client.get("/api/profile/body").json()["goal_plan"]["recommended"]
    goals_2 = client.get("/api/goals").json()
    assert goals_2["calories_kcal"] == rec_2["calories_kcal"]
    assert goals_2["calories_kcal"] < goals_1["calories_kcal"]


def test_alembic_0006_user_goal_plan_round_trip(tmp_path: Path) -> None:
    db_path = tmp_path / "alembic_0006.db"
    backend_dir = Path(__file__).resolve().parents[1]
    alembic_cfg = Config(str(backend_dir / "alembic.ini"))
    alembic_cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    alembic_cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path.as_posix()}")

    command.upgrade(alembic_cfg, "0005_user_body_profile")
    engine = create_engine_for_path(db_path)
    try:
        assert "user_goal_plan" not in inspect(engine).get_table_names()

        command.upgrade(alembic_cfg, "0006_user_goal_plan")
        assert "user_goal_plan" in inspect(engine).get_table_names()
        indexes = {
            idx["name"] for idx in inspect(engine).get_indexes("user_goal_plan")
        }
        assert "ix_user_goal_plan_user_id" in indexes

        with engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO users (email, display_name, password_hash, is_admin, unit_system, created_at) "
                    "VALUES ('gp@example.com', 'GP', 'hash', 0, 'imperial', '2026-01-01T00:00:00Z')"
                )
            )
            uid = conn.execute(text("SELECT id FROM users")).scalar_one()
            try:
                conn.execute(
                    text(
                        "INSERT INTO user_goal_plan (user_id, goal_type, updated_at) "
                        "VALUES (:uid, 'bulk', '2026-01-01T00:00:00Z')"
                    ),
                    {"uid": uid},
                )
            except Exception:
                pass
            else:
                raise AssertionError("goal_type check constraint did not fire")

        command.downgrade(alembic_cfg, "0005_user_body_profile")
        assert "user_goal_plan" not in inspect(engine).get_table_names()

        command.upgrade(alembic_cfg, "0006_user_goal_plan")
        assert "user_goal_plan" in inspect(engine).get_table_names()
    finally:
        engine.dispose()


def test_body_trends_bmi_and_measurements_crud(
    client: TestClient,
    db_session: Session,
) -> None:
    from datetime import timedelta
    from app.models.log import BodyMeasurementLog
    from app.services.profile import compute_us_navy_body_fat_pct

    assert client.get("/api/profile/body-trends").status_code == 401
    assert (
        client.post(
            "/api/profile/measurements",
            json={"log_date": date.today().isoformat(), "waist_cm": 90.0},
        ).status_code
        == 401
    )

    alice = _register(client, "trends_alice@example.com", "Alice Trends")
    today = date.today()
    d_old = today - timedelta(days=10)
    d_mid = today - timedelta(days=5)

    for log_date, weight_kg in ((d_old, 90.0), (d_mid, 88.0), (today, 86.0)):
        db_session.add(
            WeightLog(user_id=alice["id"], log_date=log_date, weight_kg=weight_kg)
        )
    db_session.commit()

    # Set height & goal weight only -> BMI trend works, no body fat points yet
    prof_resp = client.put(
        "/api/profile/body",
        json={
            "height_cm": 180.0,
            "sex": "male",
            "goal_weight_kg": 78.0,
        },
    )
    assert prof_resp.status_code == 200, prof_resp.text

    trends_initial = client.get("/api/profile/body-trends?days=30")
    assert trends_initial.status_code == 200, trends_initial.text
    ti = trends_initial.json()
    assert ti["height_cm"] == 180.0
    assert ti["goal_bmi"] == round(78.0 / (1.8 ** 2), 1)
    assert len(ti["bmi_points"]) == 3
    assert ti["bmi_points"][0]["bmi"] == round(90.0 / (1.8 ** 2), 1)
    assert ti["bmi_points"][1]["avg_7d_bmi"] == round(89.0 / (1.8 ** 2), 1)
    assert ti["bmi_points"][2]["avg_7d_bmi"] == round(87.0 / (1.8 ** 2), 1)
    assert ti["bmi_summary"]["start"] == ti["bmi_points"][0]["avg_7d_bmi"]
    assert ti["bmi_summary"]["current"] == ti["bmi_points"][-1]["avg_7d_bmi"]
    assert ti["bmi_summary"]["delta"] == round(
        ti["bmi_points"][-1]["avg_7d_bmi"] - ti["bmi_points"][0]["avg_7d_bmi"], 1
    )
    assert ti["bmi_summary"]["count"] == 3
    assert ti["body_fat_points"] == []
    assert ti["latest_measurement"] is None

    # Existing UserBodyProfile tape values without BodyMeasurementLog rows yield synthetic baseline (id=None)
    from app.models.user import UserBodyProfile

    alice_profile = db_session.query(UserBodyProfile).filter_by(user_id=alice["id"]).one()
    alice_profile.waist_cm = 94.0
    alice_profile.neck_cm = 40.0
    db_session.commit()

    baseline_trends = client.get("/api/profile/body-trends?days=30").json()
    assert len(baseline_trends["body_fat_points"]) == 1
    bp = baseline_trends["body_fat_points"][0]
    assert bp["id"] is None
    assert bp["body_fat_source"] == "us_navy"
    expected_baseline_bf = compute_us_navy_body_fat_pct("male", 180.0, 94.0, 40.0, None)
    assert bp["body_fat_pct"] == expected_baseline_bf
    assert bp["lean_mass_kg"] == round(86.0 * (1.0 - expected_baseline_bf / 100.0), 2)

    # Empty measurement POST returns 400
    bad_resp = client.post(
        "/api/profile/measurements",
        json={"log_date": today.isoformat()},
    )
    assert bad_resp.status_code == 400

    # Log historical measurement (partial waist-only carries forward neck_cm from profile)
    m1_resp = client.post(
        "/api/profile/measurements",
        json={
            "log_date": d_old.isoformat(),
            "waist_cm": 96.0,
            "note": "Start",
        },
    )
    assert m1_resp.status_code == 200, m1_resp.text
    m1 = m1_resp.json()
    assert m1["id"] is not None
    assert m1["neck_cm"] == 40.0
    assert m1["body_fat_source"] == "us_navy"
    expected_m1_bf = compute_us_navy_body_fat_pct("male", 180.0, 96.0, 40.0, None)
    assert m1["body_fat_pct"] == expected_m1_bf
    assert m1["lean_mass_kg"] == round(90.0 * (1.0 - expected_m1_bf / 100.0), 2)

    # Log newer measurement with waist update -> syncs to UserBodyProfile
    m2_resp = client.post(
        "/api/profile/measurements",
        json={
            "log_date": d_mid.isoformat(),
            "waist_cm": 92.0,
            "neck_cm": 39.5,
        },
    )
    assert m2_resp.status_code == 200, m2_resp.text
    m2 = m2_resp.json()
    prof_after_m2 = client.get("/api/profile/body").json()
    assert prof_after_m2["waist_cm"] == 92.0
    assert prof_after_m2["neck_cm"] == 39.5

    # Log manual BF% override on today -> updates computed body_fat_source='manual'
    m3_resp = client.post(
        "/api/profile/measurements",
        json={
            "log_date": today.isoformat(),
            "body_fat_pct": 19.4,
            "note": "DEXA scan",
        },
    )
    assert m3_resp.status_code == 200, m3_resp.text
    m3 = m3_resp.json()
    assert m3["body_fat_pct"] == 19.4
    assert m3["body_fat_source"] == "manual"
    assert m3["lean_mass_kg"] == round(86.0 * (1.0 - 19.4 / 100.0), 2)

    prof_after_manual = client.get("/api/profile/body").json()
    assert prof_after_manual["computed"]["body_fat_pct"] == 19.4
    assert prof_after_manual["computed"]["body_fat_source"] == "manual"

    trends_after = client.get("/api/profile/body-trends?days=30").json()
    assert len(trends_after["body_fat_points"]) == 3
    assert trends_after["body_fat_summary"]["start"] == m1["body_fat_pct"]
    assert trends_after["body_fat_summary"]["current"] == 19.4
    assert trends_after["body_fat_summary"]["delta"] == round(19.4 - m1["body_fat_pct"], 1)
    assert trends_after["body_fat_summary"]["count"] == 3

    # Toggling visible_metrics does NOT touch body_measurement_logs
    count_before_toggle = (
        db_session.query(BodyMeasurementLog).filter_by(user_id=alice["id"]).count()
    )
    assert client.put("/api/profile/body", json={"visible_metrics": {"bmi": False}}).status_code == 200
    assert (
        db_session.query(BodyMeasurementLog).filter_by(user_id=alice["id"]).count()
        == count_before_toggle
    )

    # PUT /api/profile/body with tape change upserts today's BodyMeasurementLog
    put_tape = client.put("/api/profile/body", json={"waist_cm": 90.0})
    assert put_tape.status_code == 200
    assert put_tape.json()["computed"]["body_fat_source"] == "us_navy"

    # Bob cannot delete Alice's measurement
    _register(client, "trends_bob@example.com", "Bob Trends")
    assert client.delete(f"/api/profile/measurements/{m2['id']}").status_code == 404

    # Alice deletes today's entry (updated from m3) -> profile rolls back to m2's tape values
    _login(client, "trends_alice@example.com")
    assert client.delete(f"/api/profile/measurements/{m3['id']}").status_code == 204
    prof_after_del = client.get("/api/profile/body").json()
    assert prof_after_del["waist_cm"] == 92.0
    assert prof_after_del["neck_cm"] == 39.5


def test_alembic_0009_body_measurement_logs_round_trip(tmp_path: Path) -> None:
    db_path = tmp_path / "alembic_0009.db"
    backend_dir = Path(__file__).resolve().parents[1]
    alembic_cfg = Config(str(backend_dir / "alembic.ini"))
    alembic_cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    alembic_cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path.as_posix()}")

    command.upgrade(alembic_cfg, "0008_fasting_sessions")
    engine = create_engine_for_path(db_path)
    try:
        assert "body_measurement_logs" not in inspect(engine).get_table_names()

        command.upgrade(alembic_cfg, "0009_body_measurement_logs")
        assert "body_measurement_logs" in inspect(engine).get_table_names()
        indexes = {
            idx["name"]
            for idx in inspect(engine).get_indexes("body_measurement_logs")
        }
        assert "ix_body_measurement_logs_user_id_log_date" in indexes

        with engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO users (email, display_name, password_hash, is_admin, unit_system, created_at) "
                    "VALUES ('bm@example.com', 'BM', 'hash', 0, 'imperial', '2026-01-01T00:00:00Z')"
                )
            )
            uid = conn.execute(text("SELECT id FROM users")).scalar_one()

            # Invalid body_fat_source fails check constraint
            try:
                conn.execute(
                    text(
                        "INSERT INTO body_measurement_logs (user_id, log_date, body_fat_source, created_at) "
                        "VALUES (:uid, '2026-01-01', 'invalid', '2026-01-01T00:00:00Z')"
                    ),
                    {"uid": uid},
                )
            except Exception:
                pass
            else:
                raise AssertionError("body_fat_source check constraint did not fire")

            # Invalid body_fat_pct fails check constraint
            try:
                conn.execute(
                    text(
                        "INSERT INTO body_measurement_logs (user_id, log_date, body_fat_pct, created_at) "
                        "VALUES (:uid, '2026-01-02', 99.0, '2026-01-01T00:00:00Z')"
                    ),
                    {"uid": uid},
                )
            except Exception:
                pass
            else:
                raise AssertionError("body_fat_pct check constraint did not fire")

        command.downgrade(alembic_cfg, "0008_fasting_sessions")
        assert "body_measurement_logs" not in inspect(engine).get_table_names()

        command.upgrade(alembic_cfg, "0009_body_measurement_logs")
        assert "body_measurement_logs" in inspect(engine).get_table_names()
    finally:
        engine.dispose()
