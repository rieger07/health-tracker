from __future__ import annotations

from pydantic import BaseModel


class SharingUserOut(BaseModel):
    id: int
    display_name: str
    email: str
    sharing_with_them: bool
    shared_with_me: bool


class SharingListOut(BaseModel):
    users: list[SharingUserOut]


class ShareToggleIn(BaseModel):
    enabled: bool


class ShareToggleOut(BaseModel):
    target_user_id: int
    enabled: bool
