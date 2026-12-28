from __future__ import annotations

import re

from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.food import Food
from app.models.user import User
from app.schemas.images import FoodImageOut
from app.services.auth import get_current_user
from app.services.images import (
    MAX_FOOD_IMAGE_BYTES,
    delete_food_image,
    get_images_dir,
    save_food_image,
)
from app.services.sharing import get_shared_owner_ids

router = APIRouter(tags=["images"])

_FILENAME_RE = re.compile(r"^[a-f0-9]{32}\.(jpg|png|webp)$")
_EXT_MEDIA_TYPES = {
    "jpg": "image/jpeg",
    "png": "image/png",
    "webp": "image/webp",
}


@router.post("/foods/{food_id}/image", response_model=FoodImageOut)
async def upload_food_image(
    food_id: int,
    image: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FoodImageOut:
    food = db.get(Food, food_id)
    if food is None or food.is_archived:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Food not found",
        )

    shared_owners = set(get_shared_owner_ids(db, current_user.id))
    is_visible = (
        food.owner_user_id is None
        or food.owner_user_id == current_user.id
        or food.owner_user_id in shared_owners
    )
    if not is_visible:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Food not found",
        )

    if food.source == "recipe" and food.owner_user_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the recipe owner can change a recipe photo",
        )

    data = await image.read(MAX_FOOD_IMAGE_BYTES + 1)
    saved = save_food_image(db, food, current_user, data)
    return FoodImageOut(food_id=food.id, image_url=f"/api/images/{saved.filename}")


@router.delete("/foods/{food_id}/image", status_code=status.HTTP_204_NO_CONTENT)
def remove_food_image(
    food_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    delete_food_image(db, food_id, current_user.id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/images/{filename}")
def get_image(
    filename: str,
    _current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FileResponse:
    match = _FILENAME_RE.match(filename)
    if not match:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Image not found",
        )

    images_dir = get_images_dir(db).resolve()
    candidate = (images_dir / filename).resolve()
    if candidate.parent != images_dir or not candidate.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Image not found",
        )

    ext = match.group(1)
    return FileResponse(
        path=str(candidate),
        media_type=_EXT_MEDIA_TYPES[ext],
        headers={"Cache-Control": "private, max-age=31536000, immutable"},
    )
