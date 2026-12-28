from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.user import User, UserGoal
from app.schemas.goals import UserGoalOut, UserGoalUpsert
from app.services.auth import get_current_user

router = APIRouter(prefix="/goals", tags=["goals"])


def _get_or_create_latest_goal(db: Session, user_id: int) -> UserGoal:
    today = date.today()
    goal = db.scalar(
        select(UserGoal)
        .where(UserGoal.user_id == user_id, UserGoal.effective_from <= today)
        .order_by(UserGoal.effective_from.desc(), UserGoal.id.desc())
        .limit(1)
    )
    if goal is None:
        goal = db.scalar(
            select(UserGoal)
            .where(UserGoal.user_id == user_id)
            .order_by(UserGoal.effective_from.desc(), UserGoal.id.desc())
            .limit(1)
        )
    if goal is None:
        goal = UserGoal(user_id=user_id, effective_from=today)
        db.add(goal)
        db.commit()
        db.refresh(goal)
    return goal


@router.get("/", response_model=UserGoalOut)
@router.get("", response_model=UserGoalOut, include_in_schema=False)
def get_goals(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UserGoal:
    return _get_or_create_latest_goal(db, current_user.id)


@router.put("/", response_model=UserGoalOut)
@router.put("", response_model=UserGoalOut, include_in_schema=False)
def upsert_goals(
    payload: UserGoalUpsert,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UserGoal:
    target_date = payload.effective_from or date.today()
    goal = db.scalar(
        select(UserGoal).where(
            UserGoal.user_id == current_user.id,
            UserGoal.effective_from == target_date,
        )
    )
    if goal is None:
        goal = UserGoal(user_id=current_user.id, effective_from=target_date)
        db.add(goal)

    goal.calories_kcal = payload.calories_kcal
    goal.protein_g = payload.protein_g
    goal.carbs_g = payload.carbs_g
    goal.fat_g = payload.fat_g
    goal.fiber_g = payload.fiber_g
    goal.sodium_mg = payload.sodium_mg
    goal.sugar_g = payload.sugar_g

    db.commit()
    db.refresh(goal)
    return goal
