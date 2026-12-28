from __future__ import annotations

import os
import tempfile
import uuid
from collections.abc import Iterable
from pathlib import Path

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.models.food import Food, FoodImage, utcnow
from app.models.user import User
from app.services.sharing import get_shared_owner_ids

MAX_FOOD_IMAGE_BYTES = 5 * 1024 * 1024


def get_images_dir(db: Session | None = None) -> Path:
    if db is not None:
        bind = db.get_bind()
        db_database = getattr(getattr(bind, "url", None), "database", None)
        if db_database and db_database != ":memory:":
            return Path(db_database).expanduser().resolve().parent / "images"
    return Path(settings.DATABASE_PATH).expanduser().resolve().parent / "images"


def detect_image_type(data: bytes) -> tuple[str, str] | None:
    if len(data) >= 3 and data[:3] == b"\xff\xd8\xff":
        return ("image/jpeg", "jpg")
    if len(data) >= 8 and data[:8] == b"\x89PNG\r\n\x1a\n":
        return ("image/png", "png")
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ("image/webp", "webp")
    return None


def save_food_image(
    db: Session,
    food: Food,
    user: User,
    data: bytes,
) -> FoodImage:
    if len(data) > MAX_FOOD_IMAGE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="Image exceeds the 5 MB size limit",
        )
    if not data:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Image file is empty",
        )

    detected = detect_image_type(data)
    if detected is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported image format (must be JPEG, PNG, or WebP)",
        )

    content_type, ext = detected
    images_dir = get_images_dir(db)
    images_dir.mkdir(parents=True, exist_ok=True)

    filename = f"{uuid.uuid4().hex}.{ext}"
    dest_path = images_dir / filename

    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            dir=images_dir, delete=False, suffix=".tmp"
        ) as tmp_file:
            tmp_file.write(data)
            tmp_file.flush()
            tmp_path = Path(tmp_file.name)
        os.replace(tmp_path, dest_path)
        tmp_path = None
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)

    existing = db.scalar(
        select(FoodImage).where(
            FoodImage.food_id == food.id,
            FoodImage.owner_user_id == user.id,
        )
    )
    old_filename: str | None = None
    try:
        if existing is not None:
            old_filename = existing.filename
            existing.filename = filename
            existing.content_type = content_type
            existing.size_bytes = len(data)
            existing.updated_at = utcnow()
            record = existing
        else:
            record = FoodImage(
                food_id=food.id,
                owner_user_id=user.id,
                filename=filename,
                content_type=content_type,
                size_bytes=len(data),
            )
            db.add(record)

        db.commit()
        db.refresh(record)
    except Exception:
        dest_path.unlink(missing_ok=True)
        raise

    if old_filename and old_filename != filename:
        (images_dir / old_filename).unlink(missing_ok=True)

    return record


def delete_food_image(db: Session, food_id: int, user_id: int) -> bool:
    existing = db.scalar(
        select(FoodImage).where(
            FoodImage.food_id == food_id,
            FoodImage.owner_user_id == user_id,
        )
    )
    if existing is None:
        return False

    images_dir = get_images_dir(db)
    old_filename = existing.filename
    db.delete(existing)
    db.commit()
    (images_dir / old_filename).unlink(missing_ok=True)
    return True


def get_food_image_urls_map(
    db: Session,
    food_ids: Iterable[int],
    viewer_user_id: int,
    shared_owner_ids: Iterable[int] | None = None,
) -> dict[int, str]:
    ids = {int(fid) for fid in food_ids if fid is not None}
    if not ids:
        return {}

    if shared_owner_ids is None:
        shared_ids = set(get_shared_owner_ids(db, viewer_user_id))
    else:
        shared_ids = {int(oid) for oid in shared_owner_ids if oid is not None}

    allowed_owner_ids = shared_ids | {int(viewer_user_id)}
    rows = db.scalars(
        select(FoodImage)
        .where(
            FoodImage.food_id.in_(ids),
            FoodImage.owner_user_id.in_(allowed_owner_ids),
        )
        .order_by(FoodImage.updated_at.asc(), FoodImage.id.asc())
    ).all()

    result: dict[int, str] = {}
    for row in rows:
        if row.owner_user_id != viewer_user_id:
            result[row.food_id] = f"/api/images/{row.filename}"
    for row in rows:
        if row.owner_user_id == viewer_user_id:
            result[row.food_id] = f"/api/images/{row.filename}"
    return result
