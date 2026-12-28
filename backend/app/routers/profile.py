from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.user import User
from app.schemas.profile import BodyProfileOut, BodyProfileUpdate
from app.services.auth import get_current_user
from app.services.profile import (
    build_body_profile_out,
    get_or_create_body_profile,
    update_body_profile,
)

router = APIRouter(prefix="/profile", tags=["profile"])


@router.get("/body", response_model=BodyProfileOut)
def get_body_profile(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> BodyProfileOut:
    profile = get_or_create_body_profile(db, current_user.id)
    return build_body_profile_out(db, profile)


@router.put("/body", response_model=BodyProfileOut)
def put_body_profile(
    payload: BodyProfileUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> BodyProfileOut:
    profile = update_body_profile(db, current_user.id, payload)
    return build_body_profile_out(db, profile)
