from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import settings
from app.database import SessionLocal, get_db, init_db
from app.models.food import Food
from app.routers import (
    admin,
    auth,
    fasting,
    foods,
    goals,
    images,
    logs,
    profile,
    recipes,
    scanner,
    sharing,
    supplements,
    weight,
)

logger = logging.getLogger(__name__)


def _run_optional_seeds() -> None:
    try:
        from app.services.nutrients import seed_canonical_nutrients
    except ImportError:
        seed_canonical_nutrients = None

    try:
        from app.services.usda_import import seed_starter_foods
    except ImportError:
        seed_starter_foods = None

    if seed_canonical_nutrients is None and seed_starter_foods is None:
        return

    with SessionLocal() as db:
        if seed_canonical_nutrients is not None:
            seed_canonical_nutrients(db)
        if seed_starter_foods is not None:
            seed_starter_foods(db)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    _run_optional_seeds()
    yield


app = FastAPI(title=settings.APP_NAME, lifespan=lifespan)

for module_router in (
    auth.router,
    goals.router,
    profile.router,
    foods.router,
    images.router,
    admin.router,
    scanner.router,
    recipes.router,
    logs.router,
    fasting.router,
    sharing.router,
    supplements.router,
    weight.router,
):
    app.include_router(module_router, prefix="/api")


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/config")
def get_config(db: Session = Depends(get_db)) -> dict[str, object]:
    usda_food_count = (
        db.scalar(
            select(func.count(Food.id)).where(
                Food.source.in_(("usda_foundation", "usda_sr_legacy"))
            )
        )
        or 0
    )
    return {
        "app_name": settings.APP_NAME,
        "gemini_enabled": bool(settings.GEMINI_API_KEY),
        "allow_registration": settings.ALLOW_REGISTRATION,
        "usda_food_count": int(usda_food_count),
    }


_NO_CACHE_HEADERS = {
    "Cache-Control": "no-cache, no-store, must-revalidate",
    "Pragma": "no-cache",
    "Expires": "0",
}
_IMMUTABLE_ASSET_HEADERS = {
    "Cache-Control": "public, max-age=31536000, immutable",
}
_NO_CACHE_FILENAMES = {
    "index.html",
    "sw.js",
    "registerSW.js",
    "manifest.webmanifest",
}


class _ImmutableStaticFiles(StaticFiles):
    async def get_response(self, path: str, scope):
        response = await super().get_response(path, scope)
        if response.status_code in (200, 304):
            response.headers["Cache-Control"] = _IMMUTABLE_ASSET_HEADERS[
                "Cache-Control"
            ]
        return response


def _mount_frontend(application: FastAPI) -> None:
    if not settings.FRONTEND_DIST_DIR:
        return

    dist_dir = Path(settings.FRONTEND_DIST_DIR).expanduser().resolve()
    if not dist_dir.is_dir():
        return

    assets_dir = dist_dir / "assets"
    if assets_dir.is_dir():
        application.mount(
            "/assets",
            _ImmutableStaticFiles(directory=str(assets_dir)),
            name="assets",
        )

    index_file = dist_dir / "index.html"
    if not index_file.is_file():
        return

    @application.get("/{full_path:path}", include_in_schema=False)
    def serve_spa(full_path: str):
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found")

        candidate = (dist_dir / full_path).resolve()
        if (
            full_path
            and candidate.is_relative_to(dist_dir)
            and candidate.is_file()
        ):
            if candidate.name in _NO_CACHE_FILENAMES or candidate.name.startswith(
                "workbox-"
            ):
                return FileResponse(str(candidate), headers=_NO_CACHE_HEADERS)
            return FileResponse(str(candidate))
        return FileResponse(str(index_file), headers=_NO_CACHE_HEADERS)


_mount_frontend(app)
