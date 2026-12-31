from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.user import User
from app.routers.goals import build_user_goal_out, get_or_create_carb_settings
from app.schemas.goals import UserGoalOut
from app.schemas.profile import (
    BodyMeasurementCreateIn,
    BodyMeasurementOut,
    BodyProfileOut,
    BodyProfileUpdate,
    BodyTrendsOut,
)
from app.services.auth import get_current_user
from app.services.profile import (
    apply_recommended_goals_for_user,
    build_body_profile_out,
    delete_body_measurement,
    get_body_trends,
    get_or_create_body_profile,
    update_body_profile,
    upsert_body_measurement,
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


@router.post("/body/apply-goals", response_model=UserGoalOut)
def apply_body_goals(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UserGoalOut:
    try:
        goal = apply_recommended_goals_for_user(db, current_user.id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    carb_settings = get_or_create_carb_settings(db, current_user.id)
    return build_user_goal_out(goal, carb_settings)


@router.get("/body-trends", response_model=BodyTrendsOut)
def get_body_trends_route(
    days: int = Query(default=30, ge=1, le=3650),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> BodyTrendsOut:
    return get_body_trends(db, current_user.id, days)


@router.post("/measurements", response_model=BodyMeasurementOut)
def upsert_measurement_route(
    payload: BodyMeasurementCreateIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> BodyMeasurementOut:
    try:
        return upsert_body_measurement(db, current_user.id, payload)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc


@router.delete("/measurements/{measurement_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_measurement_route(
    measurement_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    delete_body_measurement(db, current_user.id, measurement_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
