from __future__ import annotations

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.user import User
from app.schemas.supplements import (
    SupplementStackItemIn,
    SupplementStackItemOut,
    SupplementStackLogIn,
    SupplementStackLogOut,
)
from app.services.auth import get_current_user
from app.services.supplements import (
    delete_supplement_stack_item,
    list_supplement_stack,
    log_supplement_stack,
    upsert_supplement_stack_item,
)

router = APIRouter(prefix="/supplements", tags=["supplements"])


@router.get("/stack", response_model=list[SupplementStackItemOut])
def get_stack_route(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[SupplementStackItemOut]:
    return list_supplement_stack(db, current_user)


@router.post("/stack", response_model=SupplementStackItemOut)
def upsert_stack_item_route(
    payload: SupplementStackItemIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SupplementStackItemOut:
    return upsert_supplement_stack_item(db, current_user, payload)


@router.delete("/stack/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_stack_item_route(
    item_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    delete_supplement_stack_item(db, current_user, item_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/stack/log", response_model=SupplementStackLogOut)
def log_stack_route(
    payload: SupplementStackLogIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SupplementStackLogOut:
    return log_supplement_stack(db, current_user, payload)
