from __future__ import annotations

from datetime import date

from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.config import settings
from app.database import delete_food_fts, rebuild_foods_fts, sync_food_fts
from app.main import app
from app.models.food import Food


def test_health_and_config(client: TestClient) -> None:
    health_resp = client.get("/api/health")
    assert health_resp.status_code == 200
    assert health_resp.json() == {"status": "ok"}

    config_resp = client.get("/api/config")
    assert config_resp.status_code == 200
    data = config_resp.json()
    assert data["app_name"] == "Ration"
    assert isinstance(data["gemini_enabled"], bool)
    assert data["allow_registration"] == settings.ALLOW_REGISTRATION
    assert data["usda_food_count"] == 0


def test_register_first_user_admin_and_second_user_regular(
    client: TestClient,
) -> None:
    first = client.post(
        "/api/auth/register",
        json={
            "email": "  Admin@Example.COM ",
            "display_name": "First Admin",
            "password": "password1234",
        },
    )
    assert first.status_code == 201, first.text
    first_data = first.json()
    assert first_data["email"] == "admin@example.com"
    assert first_data["is_admin"] is True
    assert first_data["unit_system"] == "imperial"
    assert settings.COOKIE_NAME in first.cookies

    # Duplicate email returns 409
    dup = client.post(
        "/api/auth/register",
        json={
            "email": "admin@example.com",
            "display_name": "Duplicate",
            "password": "password1234",
        },
    )
    assert dup.status_code == 409

    # Register second user -> non-admin, explicit metric unit_system preserved
    second = client.post(
        "/api/auth/register",
        json={
            "email": "member@example.com",
            "display_name": "Second User",
            "password": "password1234",
            "unit_system": "metric",
        },
    )
    assert second.status_code == 201, second.text
    assert second.json()["is_admin"] is False
    assert second.json()["unit_system"] == "metric"


def test_registration_disabled_after_first_user(
    client: TestClient,
    monkeypatch,
) -> None:
    monkeypatch.setattr(settings, "ALLOW_REGISTRATION", False)

    # First user can still register to bootstrap the instance
    first = client.post(
        "/api/auth/register",
        json={
            "email": "bootstrap@example.com",
            "display_name": "Bootstrap Admin",
            "password": "password1234",
        },
    )
    assert first.status_code == 201
    assert first.json()["is_admin"] is True

    # Subsequent registrations are blocked
    second = client.post(
        "/api/auth/register",
        json={
            "email": "blocked@example.com",
            "display_name": "Blocked User",
            "password": "password1234",
        },
    )
    assert second.status_code == 403


def test_login_logout_me_update_and_password_change(
    client: TestClient,
    auth_client,
) -> None:
    # Unauthenticated /me returns 401
    assert client.get("/api/auth/me").status_code == 401

    auth_client(
        email="alice@example.com",
        display_name="Alice",
        password="oldpassword123",
    )

    me = client.get("/api/auth/me")
    assert me.status_code == 200
    assert me.json()["email"] == "alice@example.com"

    # Update profile
    patched = client.patch(
        "/api/auth/me",
        json={"display_name": "Alice Smith", "unit_system": "metric"},
    )
    assert patched.status_code == 200
    assert patched.json()["display_name"] == "Alice Smith"
    assert patched.json()["unit_system"] == "metric"

    # Wrong current password rejected
    bad_pw = client.post(
        "/api/auth/password",
        json={
            "current_password": "wrongpassword",
            "new_password": "newpassword456",
        },
    )
    assert bad_pw.status_code == 400

    # Valid password change succeeds
    ok_pw = client.post(
        "/api/auth/password",
        json={
            "current_password": "oldpassword123",
            "new_password": "newpassword456",
        },
    )
    assert ok_pw.status_code == 200

    # Logout clears cookie
    logout = client.post("/api/auth/logout")
    assert logout.status_code == 200
    assert client.get("/api/auth/me").status_code == 401

    # Old password fails login, new password succeeds
    old_login = client.post(
        "/api/auth/login",
        json={"email": "alice@example.com", "password": "oldpassword123"},
    )
    assert old_login.status_code == 401

    new_login = client.post(
        "/api/auth/login",
        json={"email": "alice@example.com", "password": "newpassword456"},
    )
    assert new_login.status_code == 200
    assert new_login.json()["display_name"] == "Alice Smith"


def test_goals_get_and_put(client: TestClient, auth_client) -> None:
    assert client.get("/api/goals/").status_code == 401

    auth_client(email="goals@example.com", display_name="Goals User")

    initial = client.get("/api/goals/")
    assert initial.status_code == 200
    initial_data = initial.json()
    assert initial_data["calories_kcal"] == 2000.0
    assert initial_data["protein_g"] == 150.0
    assert initial_data["effective_from"] == date.today().isoformat()

    updated = client.put(
        "/api/goals/",
        json={
            "calories_kcal": 2400,
            "protein_g": 180,
            "carbs_g": 250,
            "fat_g": 75,
            "fiber_g": 35,
            "sodium_mg": 2100,
            "sugar_g": 40,
        },
    )
    assert updated.status_code == 200
    updated_data = updated.json()
    assert updated_data["id"] == initial_data["id"]
    assert updated_data["calories_kcal"] == 2400.0
    assert updated_data["protein_g"] == 180.0

    # Also verify non-trailing slash works without redirect
    fetched = client.get("/api/goals")
    assert fetched.status_code == 200
    assert fetched.json()["calories_kcal"] == 2400.0


def test_carb_settings_defaults_update_preserve_and_compute(
    client: TestClient,
    db_session: Session,
    auth_client,
) -> None:
    from app.models.user import UserCarbSettings
    from app.routers.goals import compute_net_carbs

    auth_client(email="netcarbs@example.com", display_name="Net Carb User")

    initial = client.get("/api/goals").json()
    assert initial["carb_mode"] == "total"
    assert initial["exclude_fiber"] is True
    assert initial["exclude_sugar_alcohols"] is True
    assert initial["exclude_allulose"] is True
    assert initial["exclude_fructose"] is False

    # Update carb_mode and all 4 toggles
    updated = client.put(
        "/api/goals",
        json={
            "calories_kcal": 1800,
            "protein_g": 140,
            "carbs_g": 30,
            "fat_g": 120,
            "fiber_g": 25,
            "sodium_mg": 2300,
            "sugar_g": 10,
            "carb_mode": "net",
            "exclude_fiber": True,
            "exclude_sugar_alcohols": False,
            "exclude_allulose": True,
            "exclude_fructose": True,
        },
    )
    assert updated.status_code == 200, updated.text
    updated_data = updated.json()
    assert updated_data["carb_mode"] == "net"
    assert updated_data["exclude_fiber"] is True
    assert updated_data["exclude_sugar_alcohols"] is False
    assert updated_data["exclude_allulose"] is True
    assert updated_data["exclude_fructose"] is True

    # Omitting carb fields preserves existing carb settings
    preserved = client.put(
        "/api/goals",
        json={
            "calories_kcal": 1900,
            "protein_g": 145,
            "carbs_g": 35,
            "fat_g": 125,
            "fiber_g": 26,
            "sodium_mg": 2200,
            "sugar_g": 12,
        },
    )
    assert preserved.status_code == 200, preserved.text
    preserved_data = preserved.json()
    assert preserved_data["calories_kcal"] == 1900.0
    assert preserved_data["carb_mode"] == "net"
    assert preserved_data["exclude_fiber"] is True
    assert preserved_data["exclude_sugar_alcohols"] is False
    assert preserved_data["exclude_allulose"] is True
    assert preserved_data["exclude_fructose"] is True

    # compute_net_carbs math and zero clamping
    settings_row = UserCarbSettings(
        user_id=1,
        carb_mode="net",
        exclude_fiber=True,
        exclude_sugar_alcohols=True,
        exclude_allulose=True,
        exclude_fructose=False,
    )
    assert compute_net_carbs(30.0, 8.0, 5.0, 4.0, 3.0, settings_row) == 13.0

    settings_row.exclude_fructose = True
    assert compute_net_carbs(30.0, 8.0, 5.0, 4.0, 3.0, settings_row) == 10.0

    # Negative inputs ignored and excess subtractions clamped to 0
    assert compute_net_carbs(10.0, 8.0, 5.0, 4.0, None, settings_row) == 0.0
    assert compute_net_carbs(10.0, -2.0, None, 3.5, -1.0, settings_row) == 6.5

    # Invalid carb_mode rejected
    bad = client.put(
        "/api/goals",
        json={
            "calories_kcal": 1900,
            "protein_g": 145,
            "carbs_g": 35,
            "fat_g": 125,
            "fiber_g": 26,
            "sodium_mg": 2200,
            "sugar_g": 12,
            "carb_mode": "invalid",
        },
    )
    assert bad.status_code == 422


def test_alembic_0003_user_carb_settings_round_trip(tmp_path) -> None:
    from pathlib import Path
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import inspect
    from app.database import create_engine_for_path

    db_path = tmp_path / "alembic_carb_settings.db"
    backend_dir = Path(__file__).resolve().parents[1]
    alembic_cfg = Config(str(backend_dir / "alembic.ini"))
    alembic_cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    alembic_cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path.as_posix()}")

    command.upgrade(alembic_cfg, "0002_user_shares")
    engine = create_engine_for_path(db_path)
    try:
        assert "user_carb_settings" not in inspect(engine).get_table_names()

        command.upgrade(alembic_cfg, "0003_user_carb_settings")
        assert "user_carb_settings" in inspect(engine).get_table_names()
        indexes = {
            idx["name"] for idx in inspect(engine).get_indexes("user_carb_settings")
        }
        assert "ix_user_carb_settings_user_id" in indexes

        with engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO users (email, display_name, password_hash, is_admin, unit_system, created_at) "
                    "VALUES ('carb@example.com', 'Carb', 'hash', 0, 'imperial', '2026-01-01T00:00:00Z')"
                )
            )
            uid = conn.execute(text("SELECT id FROM users")).scalar_one()
            try:
                conn.execute(
                    text(
                        "INSERT INTO user_carb_settings (user_id, carb_mode) VALUES (:uid, 'keto')"
                    ),
                    {"uid": uid},
                )
            except Exception:
                pass
            else:
                raise AssertionError("carb_mode check constraint did not fire")

        command.downgrade(alembic_cfg, "0002_user_shares")
        assert "user_carb_settings" not in inspect(engine).get_table_names()

        command.upgrade(alembic_cfg, "0003_user_carb_settings")
        assert "user_carb_settings" in inspect(engine).get_table_names()
    finally:
        engine.dispose()


def test_cookie_secure_flag_http_vs_https(
    db_session: Session,
    monkeypatch,
) -> None:
    from app.database import get_db

    monkeypatch.setattr(settings, "COOKIE_SECURE", None)

    def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app, base_url="http://testserver") as http_client:
            http_resp = http_client.post(
                "/api/auth/register",
                json={
                    "email": "scheme@example.com",
                    "display_name": "Scheme Tester",
                    "password": "password1234",
                },
            )
            assert http_resp.status_code == 201
            http_set_cookie = http_resp.headers["set-cookie"]
            assert "HttpOnly" in http_set_cookie
            assert "SameSite=lax" in http_set_cookie
            assert "Secure" not in http_set_cookie

            proxied_resp = http_client.post(
                "/api/auth/login",
                headers={"X-Forwarded-Proto": "https, http"},
                json={
                    "email": "scheme@example.com",
                    "password": "password1234",
                },
            )
            assert proxied_resp.status_code == 200
            proxied_set_cookie = proxied_resp.headers["set-cookie"]
            assert "HttpOnly" in proxied_set_cookie
            assert "SameSite=lax" in proxied_set_cookie
            assert "Secure" in proxied_set_cookie

        with TestClient(app, base_url="https://testserver") as https_client:
            https_resp = https_client.post(
                "/api/auth/login",
                json={
                    "email": "scheme@example.com",
                    "password": "password1234",
                },
            )
            assert https_resp.status_code == 200
            https_set_cookie = https_resp.headers["set-cookie"]
            assert "HttpOnly" in https_set_cookie
            assert "SameSite=lax" in https_set_cookie
            assert "Secure" in https_set_cookie
    finally:
        app.dependency_overrides.clear()


def test_foods_fts_helpers(db_session: Session) -> None:
    food = Food(
        source="usda_foundation",
        name="Rolled Oats",
        brand="Generic",
        category="Grains",
        calories_kcal=389.0,
        protein_g=16.9,
        carbs_g=66.3,
        fat_g=6.9,
    )
    db_session.add(food)
    db_session.commit()
    db_session.refresh(food)

    sync_food_fts(db_session, food)
    db_session.commit()

    rows = db_session.execute(
        text("SELECT food_id FROM foods_fts WHERE foods_fts MATCH 'oats'")
    ).fetchall()
    assert [row[0] for row in rows] == [food.id]

    delete_food_fts(db_session, food.id)
    db_session.commit()
    rows = db_session.execute(
        text("SELECT food_id FROM foods_fts WHERE foods_fts MATCH 'oats'")
    ).fetchall()
    assert rows == []

    rebuild_foods_fts(db_session)
    db_session.commit()
    rows = db_session.execute(
        text("SELECT food_id FROM foods_fts WHERE foods_fts MATCH 'rolled'")
    ).fetchall()
    assert [row[0] for row in rows] == [food.id]
