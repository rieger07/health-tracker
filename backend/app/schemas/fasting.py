from __future__ import annotations

from datetime import date, datetime

from pydantic import BaseModel, Field


class FastingStartIn(BaseModel):
    started_at: datetime | None = None
    target_hours: float = Field(default=16.0, gt=0, le=168)
    is_fasting_day: bool = False
    fast_date: date | None = None
    note: str | None = None


class FastingUpdateIn(BaseModel):
    started_at: datetime | None = None
    ended_at: datetime | None = None
    target_hours: float | None = Field(default=None, gt=0, le=168)
    is_fasting_day: bool | None = None
    fast_date: date | None = None
    note: str | None = None


class FastingEndIn(BaseModel):
    ended_at: datetime | None = None
    note: str | None = None


class FastingDayToggleIn(BaseModel):
    fast_date: date
    enabled: bool


class FastingSessionOut(BaseModel):
    id: int
    started_at: datetime
    ended_at: datetime | None = None
    target_hours: float
    elapsed_hours: float
    is_active: bool
    met_target: bool
    is_fasting_day: bool
    fast_date: date | None = None
    note: str | None = None


class FastingSummaryOut(BaseModel):
    active_fast: FastingSessionOut | None = None
    fasting_day_dates: list[date]
    recent_fasts: list[FastingSessionOut]
    completed_count: int
    target_met_count: int
    avg_duration_hours: float
    longest_duration_hours: float
    fasting_days_count: int
