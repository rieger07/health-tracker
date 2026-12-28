from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.user import User
from app.schemas.recipes import (
    RecipeCreateIn,
    RecipeDetail,
    RecipeSummary,
    RecipeUpdateIn,
)
from app.services.auth import get_current_user
from app.services.recipes import (
    create_recipe,
    delete_recipe,
    get_recipe_detail,
    list_recipes,
    update_recipe,
)

router = APIRouter(prefix="/recipes", tags=["recipes"])


@router.get("/", response_model=list[RecipeSummary])
@router.get("", response_model=list[RecipeSummary], include_in_schema=False)
def list_recipes_route(
    q: str | None = Query(default=None),
    category: str | None = Query(default=None),
    tag: str | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[RecipeSummary]:
    return list_recipes(db, current_user, q=q, category=category, tag=tag)


@router.post("/", response_model=RecipeDetail, status_code=status.HTTP_201_CREATED)
@router.post(
    "",
    response_model=RecipeDetail,
    status_code=status.HTTP_201_CREATED,
    include_in_schema=False,
)
def create_recipe_route(
    payload: RecipeCreateIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> RecipeDetail:
    return create_recipe(db, payload, current_user)


@router.get("/{recipe_id}", response_model=RecipeDetail)
def get_recipe_route(
    recipe_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> RecipeDetail:
    return get_recipe_detail(db, recipe_id, current_user)


@router.put("/{recipe_id}", response_model=RecipeDetail)
def update_recipe_route(
    recipe_id: int,
    payload: RecipeUpdateIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> RecipeDetail:
    return update_recipe(db, recipe_id, payload, current_user)


@router.delete("/{recipe_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_recipe_route(
    recipe_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    delete_recipe(db, recipe_id, current_user)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
