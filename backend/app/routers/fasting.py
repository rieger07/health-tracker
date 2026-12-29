from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.user import User
from app.schemas.fasting import (
    FastingDayToggleIn,
    FastingEndIn,
    FastingSessionOut,
    FastingStartIn,
    FastingSummaryOut,
    FastingUpdateIn,
)
from app.services.auth import get_current_user
from app.services.fasting import (
    delete_fast,
    end_fast,
    get_fasting_summary,
    start_fast,
    toggle_fasting_day,
    update_fast,
)

router = APIRouter(prefix="/fasting", tags=["fasting"])


@router.get("/", response_model=FastingSummaryOut)
@router.get("", response_model=FastingSummaryOut, include_in_schema=False)
def get_fasting_summary_route(
    days: int = Query(default=30, ge=1, le=365),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FastingSummaryOut:
    return get_fasting_summary(db, current_user, days=days)


@router.post("/start", response_model=FastingSessionOut)
def start_fast_route(
    payload: FastingStartIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FastingSessionOut:
    return start_fast(db, current_user, payload)


@router.post("/day", response_model=FastingSummaryOut)
def toggle_fasting_day_route(
    payload: FastingDayToggleIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FastingSummaryOut:
    return toggle_fasting_day(db, current_user, payload)


@router.post("/{session_id}/end", response_model=FastingSessionOut)
def end_fast_route(
    session_id: int,
    payload: FastingEndIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FastingSessionOut:
    return end_fast(db, current_user, session_id, payload)


@router.put("/{session_id}", response_model=FastingSessionOut)
def update_fast_route(
    session_id: int,
    payload: FastingUpdateIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FastingSessionOut:
    return update_fast(db, current_user, session_id, payload)


@router.delete("/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_fast_route(
    session_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    delete_fast(db, current_user, session_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
