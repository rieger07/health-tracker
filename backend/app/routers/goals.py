from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.user import User, UserCarbSettings, UserGoal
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


def get_or_create_carb_settings(db: Session, user_id: int) -> UserCarbSettings:
    carb_settings = db.scalar(
        select(UserCarbSettings).where(UserCarbSettings.user_id == user_id)
    )
    if carb_settings is None:
        carb_settings = UserCarbSettings(user_id=user_id)
        db.add(carb_settings)
        db.commit()
        db.refresh(carb_settings)
    return carb_settings


def build_user_goal_out(
    goal: UserGoal,
    carb_settings: UserCarbSettings,
) -> UserGoalOut:
    return UserGoalOut(
        id=goal.id,
        effective_from=goal.effective_from,
        calories_kcal=goal.calories_kcal,
        protein_g=goal.protein_g,
        carbs_g=goal.carbs_g,
        fat_g=goal.fat_g,
        fiber_g=goal.fiber_g,
        sodium_mg=goal.sodium_mg,
        sugar_g=goal.sugar_g,
        carb_mode=carb_settings.carb_mode,  # type: ignore[arg-type]
        exclude_fiber=carb_settings.exclude_fiber,
        exclude_sugar_alcohols=carb_settings.exclude_sugar_alcohols,
        exclude_allulose=carb_settings.exclude_allulose,
        exclude_fructose=carb_settings.exclude_fructose,
    )


def compute_net_carbs(
    carbs_g: float,
    fiber_g: float | None,
    sugar_alcohols_g: float | None,
    allulose_g: float | None,
    fructose_g: float | None,
    carb_settings: UserCarbSettings,
) -> float:
    result = float(carbs_g or 0.0)
    if carb_settings.exclude_fiber and fiber_g is not None and fiber_g > 0:
        result -= float(fiber_g)
    if (
        carb_settings.exclude_sugar_alcohols
        and sugar_alcohols_g is not None
        and sugar_alcohols_g > 0
    ):
        result -= float(sugar_alcohols_g)
    if carb_settings.exclude_allulose and allulose_g is not None and allulose_g > 0:
        result -= float(allulose_g)
    if carb_settings.exclude_fructose and fructose_g is not None and fructose_g > 0:
        result -= float(fructose_g)
    return max(0.0, round(result, 4))


@router.get("/", response_model=UserGoalOut)
@router.get("", response_model=UserGoalOut, include_in_schema=False)
def get_goals(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UserGoalOut:
    goal = _get_or_create_latest_goal(db, current_user.id)
    carb_settings = get_or_create_carb_settings(db, current_user.id)
    return build_user_goal_out(goal, carb_settings)


@router.put("/", response_model=UserGoalOut)
@router.put("", response_model=UserGoalOut, include_in_schema=False)
def upsert_goals(
    payload: UserGoalUpsert,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UserGoalOut:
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

    carb_settings = get_or_create_carb_settings(db, current_user.id)
    if payload.carb_mode is not None:
        carb_settings.carb_mode = payload.carb_mode
    if payload.exclude_fiber is not None:
        carb_settings.exclude_fiber = payload.exclude_fiber
    if payload.exclude_sugar_alcohols is not None:
        carb_settings.exclude_sugar_alcohols = payload.exclude_sugar_alcohols
    if payload.exclude_allulose is not None:
        carb_settings.exclude_allulose = payload.exclude_allulose
    if payload.exclude_fructose is not None:
        carb_settings.exclude_fructose = payload.exclude_fructose

    db.commit()
    db.refresh(goal)
    db.refresh(carb_settings)
    return build_user_goal_out(goal, carb_settings)
