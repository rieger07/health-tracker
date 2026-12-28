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
