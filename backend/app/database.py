from __future__ import annotations

from collections.abc import Generator
from pathlib import Path
from typing import TYPE_CHECKING

from sqlalchemy import Engine, create_engine, event, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import settings

if TYPE_CHECKING:
    from app.models.food import Food

FOODS_FTS_DDL = (
    "CREATE VIRTUAL TABLE IF NOT EXISTS foods_fts "
    "USING fts5(food_id UNINDEXED, name, brand, category)"
)


class Base(DeclarativeBase):
    pass


def _configure_sqlite_connection(dbapi_connection, _connection_record) -> None:
    cursor = dbapi_connection.cursor()
    try:
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA busy_timeout=5000")
    finally:
        cursor.close()


def create_engine_for_path(db_path: str | Path, *, ensure_dir: bool = True) -> Engine:
    path = Path(db_path).expanduser()
    if ensure_dir:
        path.parent.mkdir(parents=True, exist_ok=True)
    sqlite_engine = create_engine(
        f"sqlite:///{path.as_posix()}",
        connect_args={"check_same_thread": False},
        future=True,
    )
    event.listen(sqlite_engine, "connect", _configure_sqlite_connection)
    return sqlite_engine


engine: Engine = create_engine_for_path(settings.DATABASE_PATH, ensure_dir=False)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine, future=True)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db(target_engine: Engine | None = None) -> None:
    import app.models  # noqa: F401 - ensure all ORM models are registered

    active_engine = target_engine or engine
    if active_engine is engine:
        settings.ensure_database_dir()

    Base.metadata.create_all(bind=active_engine)
    with active_engine.begin() as conn:
        conn.execute(text(FOODS_FTS_DDL))


def sync_food_fts(db: Session, food: Food) -> None:
    db.execute(
        text("DELETE FROM foods_fts WHERE food_id = :food_id"),
        {"food_id": int(food.id)},
    )
    if not food.is_archived:
        db.execute(
            text(
                "INSERT INTO foods_fts(food_id, name, brand, category) "
                "VALUES (:food_id, :name, :brand, :category)"
            ),
            {
                "food_id": int(food.id),
                "name": food.name or "",
                "brand": food.brand or "",
                "category": food.category or "",
            },
        )


def delete_food_fts(db: Session, food_id: int) -> None:
    db.execute(
        text("DELETE FROM foods_fts WHERE food_id = :food_id"),
        {"food_id": int(food_id)},
    )


def rebuild_foods_fts(db: Session) -> None:
    db.execute(text("DELETE FROM foods_fts"))
    db.execute(
        text(
            "INSERT INTO foods_fts(food_id, name, brand, category) "
            "SELECT id, name, COALESCE(brand, ''), COALESCE(category, '') "
            "FROM foods WHERE is_archived = 0"
        )
    )
