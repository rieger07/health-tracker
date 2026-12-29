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

_FOOD_LOGS_COLUMNS = (
    "id, user_id, log_date, meal_slot, food_id, food_name_snapshot, "
    "quantity, unit_label, resolved_grams, basis_factor, "
    "calories_kcal, protein_g, carbs_g, fat_g, fiber_g, sugar_g, "
    "added_sugar_g, saturated_fat_g, trans_fat_g, cholesterol_mg, "
    "sodium_mg, micronutrients_json, created_at"
)

_FOOD_LOGS_NEW_DDL = """
CREATE TABLE food_logs_new (
    id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    log_date DATE NOT NULL,
    meal_slot VARCHAR(16) NOT NULL,
    food_id INTEGER,
    food_name_snapshot VARCHAR(255) NOT NULL,
    quantity FLOAT NOT NULL,
    unit_label VARCHAR(128) NOT NULL,
    resolved_grams FLOAT,
    basis_factor FLOAT NOT NULL,
    calories_kcal FLOAT NOT NULL,
    protein_g FLOAT NOT NULL,
    carbs_g FLOAT NOT NULL,
    fat_g FLOAT NOT NULL,
    fiber_g FLOAT,
    sugar_g FLOAT,
    added_sugar_g FLOAT,
    saturated_fat_g FLOAT,
    trans_fat_g FLOAT,
    cholesterol_mg FLOAT,
    sodium_mg FLOAT,
    micronutrients_json TEXT NOT NULL DEFAULT '{}',
    created_at DATETIME NOT NULL,
    CONSTRAINT ck_food_logs_meal_slot CHECK (meal_slot IN ('breakfast', 'lunch', 'dinner', 'snack', 'supplement')),
    FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE,
    FOREIGN KEY(food_id) REFERENCES foods (id) ON DELETE SET NULL
)
"""


def _ensure_food_logs_supplement_slot(active_engine: Engine) -> None:
    raw_conn = active_engine.raw_connection()
    orig_isolation = raw_conn.isolation_level
    try:
        cursor = raw_conn.cursor()
        row = cursor.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='food_logs'"
        ).fetchone()
        if row is None or not row[0] or "'supplement'" in row[0]:
            return

        raw_conn.commit()
        raw_conn.isolation_level = None
        cursor.execute("PRAGMA foreign_keys=OFF")
        try:
            cursor.execute("BEGIN")
            cursor.execute(_FOOD_LOGS_NEW_DDL)
            cursor.execute(
                f"INSERT INTO food_logs_new ({_FOOD_LOGS_COLUMNS}) "
                f"SELECT {_FOOD_LOGS_COLUMNS} FROM food_logs"
            )
            cursor.execute("DROP TABLE food_logs")
            cursor.execute("ALTER TABLE food_logs_new RENAME TO food_logs")
            cursor.execute(
                "CREATE INDEX IF NOT EXISTS ix_food_logs_user_id_log_date "
                "ON food_logs (user_id, log_date)"
            )
            cursor.execute("COMMIT")
        except Exception:
            cursor.execute("ROLLBACK")
            raise
        finally:
            cursor.execute("PRAGMA foreign_keys=ON")
    finally:
        raw_conn.isolation_level = orig_isolation
        raw_conn.close()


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
    _ensure_food_logs_supplement_slot(active_engine)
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
