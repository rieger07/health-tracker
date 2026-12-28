from __future__ import annotations

from pydantic import BaseModel


class FoodImageOut(BaseModel):
    food_id: int
    image_url: str
