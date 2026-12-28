from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session

from app.config import settings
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
    NutritionStatsOut,
)
from app.schemas.suggestions import (
    AiMealSuggestionsOut,
    AiMealSuggestionsRequest,
    DailySuggestionsOut,
    SuggestionFocus,
)
from app.services.auth import get_current_user
from app.services.diary import (
    copy_day_logs,
    create_food_log,
    delete_food_log,
    get_daily_diary,
    get_logs_summary,
    get_nutrition_stats,
    update_food_log,
)
from app.services.suggestions import (
    call_gemini_meal_suggestions,
    get_daily_suggestions,
    prepare_ai_suggestions_prompt,
    resolve_ai_meal_suggestions,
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


@router.get("/stats", response_model=NutritionStatsOut)
def get_stats_route(
    days: int = Query(default=30, ge=1, le=365),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> NutritionStatsOut:
    return get_nutrition_stats(db, current_user, days)


@router.post("/copy-day", response_model=CopyDayResponse)
def copy_day_route(
    payload: CopyDayRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CopyDayResponse:
    return copy_day_logs(db, current_user, payload)


@router.get("/suggestions", response_model=DailySuggestionsOut)
def get_suggestions_route(
    log_date: date | None = Query(default=None, alias="date"),
    focus: SuggestionFocus = Query(default="auto"),
    limit: int = Query(default=12, ge=1, le=30),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DailySuggestionsOut:
    target_date = log_date or date.today()
    return get_daily_suggestions(db, current_user, target_date, focus=focus, limit=limit)


@router.post("/suggestions/ai", response_model=AiMealSuggestionsOut)
async def get_ai_suggestions_route(
    payload: AiMealSuggestionsRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AiMealSuggestionsOut:
    if not settings.GEMINI_API_KEY:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Gemini API is not configured. Set GEMINI_API_KEY to enable AI meal suggestions.",
        )
    target_date = payload.date or date.today()
    prompt, _visible_food_ids = prepare_ai_suggestions_prompt(
        db,
        current_user,
        target_date,
        payload.focus,
        payload.preferences,
    )
    raw_ideas = await run_in_threadpool(call_gemini_meal_suggestions, prompt)
    return resolve_ai_meal_suggestions(
        db,
        current_user,
        raw_ideas,
        target_date,
        payload.focus,
    )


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
