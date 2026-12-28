from __future__ import annotations

from collections.abc import Iterable

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.user import User, UserShare


def get_shared_owner_ids(db: Session, viewer_user_id: int) -> list[int]:
    rows = db.scalars(
        select(UserShare.owner_user_id)
        .where(UserShare.shared_with_user_id == viewer_user_id)
        .order_by(UserShare.owner_user_id.asc())
    ).all()
    return [int(owner_id) for owner_id in rows]


def get_owner_names_map(db: Session, owner_ids: Iterable[int]) -> dict[int, str]:
    ids = {int(owner_id) for owner_id in owner_ids if owner_id is not None}
    if not ids:
        return {}
    rows = db.execute(
        select(User.id, User.display_name).where(User.id.in_(ids))
    ).all()
    return {int(user_id): display_name for user_id, display_name in rows}


def list_sharing_users(db: Session, current_user: User) -> list[dict]:
    other_users = db.scalars(
        select(User)
        .where(User.id != current_user.id)
        .order_by(User.display_name.asc(), User.id.asc())
    ).all()
    if not other_users:
        return []

    sharing_with_ids = {
        int(target_id)
        for target_id in db.scalars(
            select(UserShare.shared_with_user_id).where(
                UserShare.owner_user_id == current_user.id
            )
        ).all()
    }
    shared_with_me_ids = set(get_shared_owner_ids(db, current_user.id))

    return [
        {
            "id": user.id,
            "display_name": user.display_name,
            "email": user.email,
            "sharing_with_them": user.id in sharing_with_ids,
            "shared_with_me": user.id in shared_with_me_ids,
        }
        for user in other_users
    ]


def set_user_share(
    db: Session,
    owner_user: User,
    target_user_id: int,
    enabled: bool,
) -> bool:
    if target_user_id == owner_user.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot share with yourself",
        )

    target_user = db.get(User, target_user_id)
    if target_user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Target user not found",
        )

    existing = db.scalar(
        select(UserShare).where(
            UserShare.owner_user_id == owner_user.id,
            UserShare.shared_with_user_id == target_user_id,
        )
    )

    if enabled:
        if existing is None:
            db.add(
                UserShare(
                    owner_user_id=owner_user.id,
                    shared_with_user_id=target_user_id,
                )
            )
            db.commit()
    else:
        if existing is not None:
            db.delete(existing)
            db.commit()

    return enabled
