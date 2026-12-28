from __future__ import annotations

from collections.abc import Callable, Generator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session, sessionmaker

from app.database import create_engine_for_path, get_db, init_db
import app.main as main_module
from app.main import app


@pytest.fixture(autouse=True)
def _isolate_app_lifespan(monkeypatch: pytest.MonkeyPatch) -> None:
    """Prevent TestClient lifespan from touching the default backend/data DB."""
    monkeypatch.setattr(main_module, "init_db", lambda target_engine=None: None)
    monkeypatch.setattr(main_module, "_run_optional_seeds", lambda: None)


@pytest.fixture()
def test_db_path(tmp_path: Path) -> Path:
    return tmp_path / "test_ration.db"


@pytest.fixture()
def db_session(test_db_path: Path) -> Generator[Session, None, None]:
    test_engine = create_engine_for_path(test_db_path)
    init_db(target_engine=test_engine)
    testing_session_local = sessionmaker(
        autocommit=False,
        autoflush=False,
        bind=test_engine,
        future=True,
    )
    session = testing_session_local()
    try:
        yield session
    finally:
        session.close()
        test_engine.dispose()


@pytest.fixture()
def client(db_session: Session) -> Generator[TestClient, None, None]:
    def override_get_db() -> Generator[Session, None, None]:
        try:
            yield db_session
        finally:
            pass

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app, base_url="http://testserver") as test_client:
        yield test_client
    app.dependency_overrides.clear()


@pytest.fixture()
def auth_client(
    client: TestClient,
) -> Callable[..., TestClient]:
    def _register_and_login(
        email: str = "user@example.com",
        display_name: str = "Test User",
        password: str = "strongpassword123",
    ) -> TestClient:
        response = client.post(
            "/api/auth/register",
            json={
                "email": email,
                "display_name": display_name,
                "password": password,
            },
        )
        assert response.status_code == 201, response.text
        return client

    return _register_and_login
