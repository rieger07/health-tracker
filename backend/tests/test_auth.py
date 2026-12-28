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
