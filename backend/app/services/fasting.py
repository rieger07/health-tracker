from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone

from fastapi import HTTPException, status
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.models.log import FastingSession
from app.models.user import User
from app.schemas.fasting import (
    FastingDayToggleIn,
    FastingEndIn,
    FastingSessionOut,
    FastingStartIn,
    FastingSummaryOut,
    FastingUpdateIn,
)

MARKER_NOTE = "Fasting day"


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def serialize_fasting_session(
    session: FastingSession,
    now: datetime | None = None,
) -> FastingSessionOut:
    ref_now = _as_utc(now) if now is not None else utcnow()
    started = _as_utc(session.started_at)
    ended = _as_utc(session.ended_at) if session.ended_at is not None else None
    end_ref = ended if ended is not None else ref_now

    elapsed_seconds = max(0.0, (end_ref - started).total_seconds())
    elapsed_hours = round(elapsed_seconds / 3600.0, 2)
    is_active = ended is None
    met_target = elapsed_hours >= float(session.target_hours)

    return FastingSessionOut(
        id=session.id,
        started_at=started,
        ended_at=ended,
        target_hours=float(session.target_hours),
        elapsed_hours=elapsed_hours,
        is_active=is_active,
        met_target=met_target,
        is_fasting_day=bool(session.is_fasting_day),
        fast_date=session.fast_date,
        note=session.note,
    )


def _get_user_fast(db: Session, user: User, session_id: int) -> FastingSession:
    session = db.get(FastingSession, session_id)
    if session is None or session.user_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Fasting session not found",
        )
    return session


def get_fasting_summary(
    db: Session,
    user: User,
    days: int = 30,
) -> FastingSummaryOut:
    now = utcnow()
    today = date.today()
    window_start = today - timedelta(days=days - 1)
    window_start_dt = datetime.combine(window_start, time.min, tzinfo=timezone.utc)

    active_row = db.scalar(
        select(FastingSession)
        .where(
            FastingSession.user_id == user.id,
            FastingSession.ended_at.is_(None),
        )
        .order_by(FastingSession.started_at.desc(), FastingSession.id.desc())
        .limit(1)
    )

    recent_rows = list(
        db.scalars(
            select(FastingSession)
            .where(
                FastingSession.user_id == user.id,
                or_(
                    FastingSession.ended_at.is_(None),
                    FastingSession.started_at >= window_start_dt,
                    FastingSession.fast_date >= window_start,
                ),
            )
            .order_by(FastingSession.started_at.desc(), FastingSession.id.desc())
            .limit(30)
        )
    )

    fasting_day_dates = sorted(
        {
            d
            for d in db.scalars(
                select(FastingSession.fast_date).where(
                    FastingSession.user_id == user.id,
                    FastingSession.is_fasting_day.is_(True),
                    FastingSession.fast_date.is_not(None),
                    FastingSession.fast_date >= window_start,
                    FastingSession.fast_date <= today,
                )
            ).all()
            if d is not None
        }
    )

    recent_out = [serialize_fasting_session(row, now=now) for row in recent_rows]
    completed = [s for s in recent_out if not s.is_active]
    completed_count = len(completed)
    target_met_count = sum(1 for s in completed if s.met_target)
    avg_duration_hours = (
        round(sum(s.elapsed_hours for s in completed) / completed_count, 2)
        if completed_count > 0
        else 0.0
    )
    longest_duration_hours = (
        round(max(s.elapsed_hours for s in completed), 2)
        if completed_count > 0
        else 0.0
    )

    return FastingSummaryOut(
        active_fast=serialize_fasting_session(active_row, now=now)
        if active_row is not None
        else None,
        fasting_day_dates=fasting_day_dates,
        recent_fasts=recent_out,
        completed_count=completed_count,
        target_met_count=target_met_count,
        avg_duration_hours=avg_duration_hours,
        longest_duration_hours=longest_duration_hours,
        fasting_days_count=len(fasting_day_dates),
    )


def start_fast(
    db: Session,
    user: User,
    payload: FastingStartIn,
) -> FastingSessionOut:
    existing_active = db.scalar(
        select(FastingSession).where(
            FastingSession.user_id == user.id,
            FastingSession.ended_at.is_(None),
        )
    )
    if existing_active is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An active fast is already in progress. End it before starting a new one.",
        )

    now = utcnow()
    started_at = _as_utc(payload.started_at) if payload.started_at is not None else now
    if started_at > now + timedelta(minutes=5):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Start time cannot be more than 5 minutes in the future",
        )

    fast_date = payload.fast_date
    if payload.is_fasting_day and fast_date is None:
        fast_date = started_at.date()

    session = FastingSession(
        user_id=user.id,
        started_at=started_at,
        ended_at=None,
        target_hours=payload.target_hours,
        is_fasting_day=payload.is_fasting_day,
        fast_date=fast_date,
        note=payload.note,
    )
    db.add(session)
    db.commit()
    db.refresh(session)
    return serialize_fasting_session(session, now=now)


def end_fast(
    db: Session,
    user: User,
    session_id: int,
    payload: FastingEndIn,
) -> FastingSessionOut:
    session = _get_user_fast(db, user, session_id)
    now = utcnow()
    ended_at = _as_utc(payload.ended_at) if payload.ended_at is not None else now
    started_at = _as_utc(session.started_at)
    if ended_at <= started_at:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="End time must be after start time",
        )

    session.ended_at = ended_at
    if "note" in payload.model_fields_set:
        session.note = payload.note

    db.commit()
    db.refresh(session)
    return serialize_fasting_session(session, now=now)


def update_fast(
    db: Session,
    user: User,
    session_id: int,
    payload: FastingUpdateIn,
) -> FastingSessionOut:
    session = _get_user_fast(db, user, session_id)
    fields = payload.model_fields_set

    new_started = (
        _as_utc(payload.started_at)
        if "started_at" in fields and payload.started_at is not None
        else _as_utc(session.started_at)
    )
    if "ended_at" in fields:
        new_ended = _as_utc(payload.ended_at) if payload.ended_at is not None else None
    else:
        new_ended = _as_utc(session.ended_at) if session.ended_at is not None else None

    if new_ended is not None and new_ended <= new_started:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="End time must be after start time",
        )

    if "started_at" in fields and payload.started_at is not None:
        session.started_at = new_started
    if "ended_at" in fields:
        session.ended_at = new_ended
    if "target_hours" in fields and payload.target_hours is not None:
        session.target_hours = payload.target_hours
    if "is_fasting_day" in fields and payload.is_fasting_day is not None:
        session.is_fasting_day = payload.is_fasting_day
    if "fast_date" in fields:
        session.fast_date = payload.fast_date
    if "note" in fields:
        session.note = payload.note

    db.commit()
    db.refresh(session)
    return serialize_fasting_session(session)


def delete_fast(db: Session, user: User, session_id: int) -> None:
    session = _get_user_fast(db, user, session_id)
    db.delete(session)
    db.commit()


def toggle_fasting_day(
    db: Session,
    user: User,
    payload: FastingDayToggleIn,
) -> FastingSummaryOut:
    existing = list(
        db.scalars(
            select(FastingSession).where(
                FastingSession.user_id == user.id,
                FastingSession.fast_date == payload.fast_date,
            )
        )
    )

    if payload.enabled:
        if not any(s.is_fasting_day for s in existing):
            if existing:
                existing[0].is_fasting_day = True
            else:
                start_dt = datetime.combine(
                    payload.fast_date, time.min, tzinfo=timezone.utc
                )
                end_dt = start_dt + timedelta(hours=24)
                db.add(
                    FastingSession(
                        user_id=user.id,
                        started_at=start_dt,
                        ended_at=end_dt,
                        target_hours=24.0,
                        is_fasting_day=True,
                        fast_date=payload.fast_date,
                        note=MARKER_NOTE,
                    )
                )
            db.commit()
    else:
        changed = False
        for session in existing:
            if session.note == MARKER_NOTE and session.is_fasting_day:
                db.delete(session)
                changed = True
            elif session.is_fasting_day:
                session.is_fasting_day = False
                changed = True
        if changed:
            db.commit()

    return get_fasting_summary(db, user, days=30)
