from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.user import User
from app.schemas.diary import WeightEntryOut, WeightHistoryOut, WeightLogCreateIn
from app.services.auth import get_current_user
from app.services.diary import (
    delete_weight_entry,
    get_weight_history,
    upsert_weight_entry,
)
from app.services.profile import sync_goals_if_auto_enabled

router = APIRouter(prefix="/weight", tags=["weight"])


@router.get("/", response_model=WeightHistoryOut)
@router.get("", response_model=WeightHistoryOut, include_in_schema=False)
def get_weight_route(
    days: int = Query(default=90, ge=1, le=3650),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> WeightHistoryOut:
    return get_weight_history(db, current_user, days)


@router.post("/", response_model=WeightEntryOut)
@router.post("", response_model=WeightEntryOut, include_in_schema=False)
def upsert_weight_route(
    payload: WeightLogCreateIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> WeightEntryOut:
    entry = upsert_weight_entry(db, current_user, payload)
    sync_goals_if_auto_enabled(db, current_user.id)
    return entry


@router.delete("/{log_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_weight_route(
    log_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    delete_weight_entry(db, current_user, log_id)
    sync_goals_if_auto_enabled(db, current_user.id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
