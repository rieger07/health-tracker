from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.user import User
from app.schemas.sharing import (
    ShareToggleIn,
    ShareToggleOut,
    SharingListOut,
)
from app.services.auth import get_current_user
from app.services.sharing import list_sharing_users, set_user_share

router = APIRouter(prefix="/sharing", tags=["sharing"])


@router.get("", response_model=SharingListOut)
@router.get("/", response_model=SharingListOut, include_in_schema=False)
def get_sharing_list(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SharingListOut:
    return SharingListOut(users=list_sharing_users(db, current_user))


@router.put("/{target_user_id}", response_model=ShareToggleOut)
def update_user_share(
    target_user_id: int,
    payload: ShareToggleIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ShareToggleOut:
    enabled = set_user_share(db, current_user, target_user_id, payload.enabled)
    return ShareToggleOut(target_user_id=target_user_id, enabled=enabled)
