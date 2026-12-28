from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.user import User
from app.schemas.diary import (
    CopyDayRequest,
    CopyDayResponse,
    DailyDiaryOut,
    DailySummaryPoint,
    FoodLogCreateIn,
    FoodLogEntry,
    FoodLogUpdateIn,
)
from app.services.auth import get_current_user
from app.services.diary import (
    copy_day_logs,
    create_food_log,
    delete_food_log,
    get_daily_diary,
    get_logs_summary,
    update_food_log,
)

router = APIRouter(prefix="/logs", tags=["logs"])


@router.get("/", response_model=DailyDiaryOut)
@router.get("", response_model=DailyDiaryOut, include_in_schema=False)
def get_diary_route(
    log_date: date | None = Query(default=None, alias="date"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DailyDiaryOut:
    target_date = log_date or date.today()
    return get_daily_diary(db, current_user, target_date)


@router.get("/summary", response_model=list[DailySummaryPoint])
def get_summary_route(
    days: int = Query(default=30, ge=1, le=365),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[DailySummaryPoint]:
    return get_logs_summary(db, current_user, days)


@router.post("/copy-day", response_model=CopyDayResponse)
def copy_day_route(
    payload: CopyDayRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CopyDayResponse:
    return copy_day_logs(db, current_user, payload)


@router.post("/", response_model=FoodLogEntry, status_code=status.HTTP_201_CREATED)
@router.post(
    "",
    response_model=FoodLogEntry,
    status_code=status.HTTP_201_CREATED,
    include_in_schema=False,
)
def create_log_route(
    payload: FoodLogCreateIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FoodLogEntry:
    return create_food_log(db, current_user, payload)


@router.patch("/{log_id}", response_model=FoodLogEntry)
def update_log_route(
    log_id: int,
    payload: FoodLogUpdateIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FoodLogEntry:
    return update_food_log(db, current_user, log_id, payload)


@router.delete("/{log_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_log_route(
    log_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    delete_food_log(db, current_user, log_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
