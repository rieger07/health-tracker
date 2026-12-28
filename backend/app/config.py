from __future__ import annotations

import logging
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_SECRET_KEY = "dev-insecure-change-me-in-production"

logger = logging.getLogger(__name__)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_NAME: str = "Ration"
    DATABASE_PATH: str = "./data/health_tracker.db"
    SECRET_KEY: str = DEFAULT_SECRET_KEY
    GEMINI_API_KEY: str | None = None
    GEMINI_MODEL: str = "gemini-2.5-flash"
    ALLOW_REGISTRATION: bool = True
    OFF_USER_AGENT: str = "Ration/1.0 (self-hosted)"
    COOKIE_NAME: str = "ration_session"
    COOKIE_SECURE: bool | None = None
    ACCESS_TOKEN_EXPIRE_DAYS: int = 30
    FRONTEND_DIST_DIR: str | None = "../frontend/dist"

    def ensure_database_dir(self) -> Path:
        db_path = Path(self.DATABASE_PATH).expanduser()
        db_path.parent.mkdir(parents=True, exist_ok=True)
        return db_path


settings = Settings()

if settings.SECRET_KEY == DEFAULT_SECRET_KEY:
    logger.warning(
        "SECRET_KEY is using the default insecure development value. "
        "Set SECRET_KEY in your environment for production deployments."
    )
