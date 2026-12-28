from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.config import settings
from app.database import get_db
from app.models.user import User
from app.schemas.scanner import BarcodeLookupResult, LabelExtractionDraft
from app.services.auth import get_current_user
from app.services.barcode import lookup_barcode, serialize_food_detail
from app.services.gemini_label import (
    ALLOWED_IMAGE_MIME_TYPES,
    MAX_IMAGE_BYTES,
    extract_nutrition_label,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/scanner", tags=["scanner"])


@router.get("/barcode/{code}", response_model=BarcodeLookupResult)
def get_barcode(
    code: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> BarcodeLookupResult:
    food, normalized, source = lookup_barcode(
        db=db,
        raw_barcode=code,
        user_id=current_user.id,
        user_agent=settings.OFF_USER_AGENT,
    )
    if not normalized:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid barcode",
        )

    return BarcodeLookupResult(
        found=food is not None,
        barcode=normalized,
        gemini_enabled=bool(settings.GEMINI_API_KEY),
        food=serialize_food_detail(db, food) if food is not None else None,
        source=source,
    )


@router.post("/label", response_model=LabelExtractionDraft)
async def scan_label(
    image: UploadFile = File(...),
    barcode: str | None = Form(default=None),
    _current_user: User = Depends(get_current_user),
) -> LabelExtractionDraft:
    if not settings.GEMINI_API_KEY:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Gemini API is not configured. Set GEMINI_API_KEY to enable label scanning.",
        )

    content_type = (image.content_type or "").lower()
    if content_type not in ALLOWED_IMAGE_MIME_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported image format. Upload JPEG, PNG, or WebP.",
        )

    image_bytes = await image.read(MAX_IMAGE_BYTES + 1)
    if not image_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded image is empty.",
        )
    if len(image_bytes) > MAX_IMAGE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="Image exceeds maximum allowed size of 10 MB.",
        )

    cleaned_barcode = barcode.strip() if barcode and barcode.strip() else None

    try:
        return await run_in_threadpool(
            extract_nutrition_label,
            image_bytes=image_bytes,
            mime_type=content_type,
            api_key=settings.GEMINI_API_KEY,
            model=settings.GEMINI_MODEL,
            barcode=cleaned_barcode,
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Gemini label extraction failed")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Failed to extract nutrition label from image.",
        ) from exc
