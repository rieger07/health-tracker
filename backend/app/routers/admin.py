from __future__ import annotations

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.orm import Session

from app.database import SessionLocal, get_db
from app.models.user import User
from app.schemas.foods import UsdaImportStatus
from app.services.auth import get_current_admin_user
from app.services.usda_import import get_import_status, start_background_usda_import

router = APIRouter(prefix="/admin", tags=["admin"])


@router.get("/import-usda/status", response_model=UsdaImportStatus)
@router.get("/usda/status", response_model=UsdaImportStatus, include_in_schema=False)
def read_usda_import_status(
    _admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
) -> UsdaImportStatus:
    return get_import_status(db)


@router.post("/import-usda", response_model=UsdaImportStatus)
@router.post("/usda/import", response_model=UsdaImportStatus, include_in_schema=False)
def trigger_usda_import(
    response: Response,
    _admin: User = Depends(get_current_admin_user),
    db: Session = Depends(get_db),
) -> UsdaImportStatus:
    import_status, started = start_background_usda_import(db, SessionLocal)
    response.status_code = (
        status.HTTP_202_ACCEPTED if started else status.HTTP_200_OK
    )
    return import_status
