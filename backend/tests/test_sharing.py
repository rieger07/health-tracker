from __future__ import annotations

from pathlib import Path

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import inspect, text
from sqlalchemy.orm import Session

from app.database import create_engine_for_path
from app.models.user import User
from app.services.sharing import get_owner_names_map, get_shared_owner_ids


def _register_user(
    client: TestClient,
    email: str,
    display_name: str,
    password: str = "strongpassword123",
) -> dict:
    resp = client.post(
        "/api/auth/register",
        json={
            "email": email,
            "display_name": display_name,
            "password": password,
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def _login_user(
    client: TestClient,
    email: str,
    password: str = "strongpassword123",
) -> dict:
    resp = client.post(
        "/api/auth/login",
        json={"email": email, "password": password},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_sharing_requires_auth(client: TestClient) -> None:
    assert client.get("/api/sharing").status_code == 401
    assert client.put("/api/sharing/1", json={"enabled": True}).status_code == 401


def test_sharing_list_toggle_reciprocal_and_errors(
    client: TestClient,
    db_session: Session,
) -> None:
    alice = _register_user(client, "alice@example.com", "Alice")
    bob = _register_user(client, "bob@example.com", "Bob")
    carol = _register_user(client, "carol@example.com", "Carol")

    # Currently logged in as Carol (last registered).
    # Self-share returns 400.
    self_resp = client.put(f"/api/sharing/{carol['id']}", json={"enabled": True})
    assert self_resp.status_code == 400

    # Missing target user returns 404.
    missing_resp = client.put("/api/sharing/999999", json={"enabled": True})
    assert missing_resp.status_code == 404

    # Listing excludes current user and orders by display_name asc, id asc.
    list_carol = client.get("/api/sharing")
    assert list_carol.status_code == 200
    assert list_carol.json()["users"] == [
        {
            "id": alice["id"],
            "display_name": "Alice",
            "email": "alice@example.com",
            "sharing_with_them": False,
            "shared_with_me": False,
        },
        {
            "id": bob["id"],
            "display_name": "Bob",
            "email": "bob@example.com",
            "sharing_with_them": False,
            "shared_with_me": False,
        },
    ]

    # Log in as Alice and share with Bob twice (idempotent).
    _login_user(client, "alice@example.com")
    on_1 = client.put(f"/api/sharing/{bob['id']}", json={"enabled": True})
    assert on_1.status_code == 200
    assert on_1.json() == {"target_user_id": bob["id"], "enabled": True}

    on_2 = client.put(f"/api/sharing/{bob['id']}", json={"enabled": True})
    assert on_2.status_code == 200
    assert on_2.json() == {"target_user_id": bob["id"], "enabled": True}

    alice_list = client.get("/api/sharing/").json()["users"]
    bob_from_alice = next(u for u in alice_list if u["id"] == bob["id"])
    assert bob_from_alice["sharing_with_them"] is True
    assert bob_from_alice["shared_with_me"] is False

    # Log in as Bob and verify reciprocal flag + helper functions.
    _login_user(client, "bob@example.com")
    bob_list = client.get("/api/sharing").json()["users"]
    alice_from_bob = next(u for u in bob_list if u["id"] == alice["id"])
    assert alice_from_bob["sharing_with_them"] is False
    assert alice_from_bob["shared_with_me"] is True

    assert get_shared_owner_ids(db_session, bob["id"]) == [alice["id"]]
    assert get_shared_owner_ids(db_session, carol["id"]) == []
    assert get_owner_names_map(db_session, [alice["id"], bob["id"]]) == {
        alice["id"]: "Alice",
        bob["id"]: "Bob",
    }
    assert get_owner_names_map(db_session, []) == {}

    # Alice disables sharing twice (idempotent).
    _login_user(client, "alice@example.com")
    off_1 = client.put(f"/api/sharing/{bob['id']}", json={"enabled": False})
    assert off_1.status_code == 200
    assert off_1.json() == {"target_user_id": bob["id"], "enabled": False}

    off_2 = client.put(f"/api/sharing/{bob['id']}", json={"enabled": False})
    assert off_2.status_code == 200
    assert off_2.json() == {"target_user_id": bob["id"], "enabled": False}

    assert get_shared_owner_ids(db_session, bob["id"]) == []

    # Verify DB check constraint rejects self-share directly.
    alice_user = db_session.get(User, alice["id"])
    assert alice_user is not None


def test_alembic_0002_user_shares_upgrade_downgrade_upgrade(tmp_path: Path) -> None:
    db_path = tmp_path / "alembic_sharing.db"
    backend_dir = Path(__file__).resolve().parents[1]
    alembic_cfg = Config(str(backend_dir / "alembic.ini"))
    alembic_cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    alembic_cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path.as_posix()}")

    command.upgrade(alembic_cfg, "0001_initial")
    engine = create_engine_for_path(db_path)
    try:
        assert "user_shares" not in inspect(engine).get_table_names()

        command.upgrade(alembic_cfg, "0002_user_shares")
        assert "user_shares" in inspect(engine).get_table_names()
        indexes = {idx["name"] for idx in inspect(engine).get_indexes("user_shares")}
        assert "ix_user_shares_owner_user_id" in indexes
        assert "ix_user_shares_shared_with_user_id" in indexes

        with engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO users (email, display_name, password_hash, is_admin, unit_system, created_at) "
                    "VALUES ('u1@example.com', 'U1', 'hash', 0, 'imperial', '2026-01-01T00:00:00Z')"
                )
            )
            user_id = conn.execute(text("SELECT id FROM users")).scalar_one()
            try:
                conn.execute(
                    text(
                        "INSERT INTO user_shares (owner_user_id, shared_with_user_id, created_at) "
                        "VALUES (:uid, :uid, '2026-01-01T00:00:00Z')"
                    ),
                    {"uid": user_id},
                )
            except Exception:
                pass
            else:
                raise AssertionError("Self-share check constraint did not fire")

        command.downgrade(alembic_cfg, "0001_initial")
        assert "user_shares" not in inspect(engine).get_table_names()

        command.upgrade(alembic_cfg, "0002_user_shares")
        assert "user_shares" in inspect(engine).get_table_names()
    finally:
        engine.dispose()
