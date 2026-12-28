from __future__ import annotations

import json
import logging
import re
import tempfile
import threading
import zipfile
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path

import httpx
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.database import rebuild_foods_fts, sync_food_fts
from app.models.food import Food, FoodNutrient, FoodPortion, Nutrient
from app.schemas.foods import UsdaImportStatus
from app.services.nutrients import (
    convert_amount_unit,
    get_nutrient_map_by_key,
    get_nutrient_map_by_usda_id,
    normalize_unit,
    seed_canonical_nutrients,
)

logger = logging.getLogger(__name__)

STARTER_FOODS_PATH = (
    Path(__file__).resolve().parent.parent / "data" / "starter_usda_foods.json"
)

USDA_DOWNLOAD_PAGE = "https://fdc.nal.usda.gov/download-datasets.html"
FALLBACK_FOUNDATION_URL = (
    "https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_foundation_food_json_2025-04-24.zip"
)
FALLBACK_SR_LEGACY_URL = (
    "https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_sr_legacy_food_json_2018-04.zip"
)

# Map primary USDA nutrient IDs (and fallbacks) to core Food columns.
# Tuple format: (food_attr, expected_unit, priority) where lower priority wins.
_CORE_USDA_MAP: dict[int, tuple[str, str, int]] = {
    1008: ("calories_kcal", "kcal", 0),
    2047: ("calories_kcal", "kcal", 1),
    2048: ("calories_kcal", "kcal", 2),
    1062: ("calories_kcal", "kcal", 3),  # kJ converted automatically
    1003: ("protein_g", "g", 0),
    1004: ("fat_g", "g", 0),
    1085: ("fat_g", "g", 1),
    1005: ("carbs_g", "g", 0),
    1050: ("carbs_g", "g", 1),
    1079: ("fiber_g", "g", 0),
    2033: ("fiber_g", "g", 1),
    2000: ("sugar_g", "g", 0),
    1063: ("sugar_g", "g", 1),
    1235: ("added_sugar_g", "g", 0),
    1258: ("saturated_fat_g", "g", 0),
    1257: ("trans_fat_g", "g", 0),
    1253: ("cholesterol_mg", "mg", 0),
    1093: ("sodium_mg", "mg", 0),
}

# Fallback USDA IDs for canonical micronutrients when primary ID is absent.
# Tuple format: (canonical_key, multiplier_if_iu_or_none)
_MICRO_USDA_FALLBACKS: dict[int, tuple[str, float | None]] = {
    1104: ("vitamin_a", 0.3),     # IU -> ug RAE approximation
    1110: ("vitamin_d", 0.025),   # IU -> ug cholecalciferol
    1190: ("folate", None),       # Folate, DFE (ug)
    1269: ("omega_6", None),      # PUFA 18:2
    1270: ("omega_3_ala", None),  # PUFA 18:3
}

_STATUS_LOCK = threading.Lock()
_IMPORT_STATE: dict[str, object] = {
    "state": "idle",
    "message": None,
    "imported_count": 0,
    "started_at": None,
    "finished_at": None,
}


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def count_usda_foods(db: Session) -> int:
    return int(
        db.scalar(
            select(func.count(Food.id)).where(
                Food.source.in_(("usda_foundation", "usda_sr_legacy")),
                Food.is_archived.is_(False),
            )
        )
        or 0
    )


def get_import_status(db: Session) -> UsdaImportStatus:
    with _STATUS_LOCK:
        snapshot = dict(_IMPORT_STATE)
    return UsdaImportStatus(
        state=snapshot["state"],  # type: ignore[arg-type]
        message=snapshot["message"],  # type: ignore[arg-type]
        imported_count=int(snapshot["imported_count"]),  # type: ignore[arg-type]
        total_usda_foods=count_usda_foods(db),
        started_at=snapshot["started_at"],  # type: ignore[arg-type]
        finished_at=snapshot["finished_at"],  # type: ignore[arg-type]
    )


def _set_status(
    *,
    state: str | None = None,
    message: str | None = None,
    imported_count: int | None = None,
    started_at: datetime | None = None,
    finished_at: datetime | None = None,
    clear_finished: bool = False,
) -> None:
    with _STATUS_LOCK:
        if state is not None:
            _IMPORT_STATE["state"] = state
        if message is not None:
            _IMPORT_STATE["message"] = message
        if imported_count is not None:
            _IMPORT_STATE["imported_count"] = imported_count
        if started_at is not None:
            _IMPORT_STATE["started_at"] = started_at
        if finished_at is not None:
            _IMPORT_STATE["finished_at"] = finished_at
        elif clear_finished:
            _IMPORT_STATE["finished_at"] = None


def _reset_import_status_for_tests() -> None:
    with _STATUS_LOCK:
        _IMPORT_STATE["state"] = "idle"
        _IMPORT_STATE["message"] = None
        _IMPORT_STATE["imported_count"] = 0
        _IMPORT_STATE["started_at"] = None
        _IMPORT_STATE["finished_at"] = None


def seed_starter_foods(db: Session) -> int:
    """Seed starter USDA staple foods idempotently. Returns newly inserted count."""
    seed_canonical_nutrients(db)
    nutrients_by_key = get_nutrient_map_by_key(db)

    raw_items = json.loads(STARTER_FOODS_PATH.read_text(encoding="utf-8"))
    existing_fdc_ids = set(
        db.scalars(select(Food.fdc_id).where(Food.fdc_id.is_not(None))).all()
    )

    inserted = 0
    for item in raw_items:
        fdc_id = int(item["fdc_id"])
        if fdc_id in existing_fdc_ids:
            continue

        portions_data = item.get("portions") or []
        default_portion = next(
            (p for p in portions_data if p.get("is_default")),
            portions_data[0] if portions_data else None,
        )

        food = Food(
            owner_user_id=None,
            source=item.get("source", "usda_sr_legacy"),
            name=item["name"],
            brand=None,
            category=item.get("category"),
            barcode=None,
            fdc_id=fdc_id,
            basis_unit="g",
            basis_amount=100.0,
            serving_size_g=(
                float(default_portion["gram_weight"])
                if default_portion and default_portion.get("gram_weight")
                else None
            ),
            serving_description=(
                default_portion["label"] if default_portion else None
            ),
            calories_kcal=float(item.get("calories_kcal", 0.0)),
            protein_g=float(item.get("protein_g", 0.0)),
            carbs_g=float(item.get("carbs_g", 0.0)),
            fat_g=float(item.get("fat_g", 0.0)),
            fiber_g=item.get("fiber_g"),
            sugar_g=item.get("sugar_g"),
            added_sugar_g=item.get("added_sugar_g"),
            saturated_fat_g=item.get("saturated_fat_g"),
            trans_fat_g=item.get("trans_fat_g"),
            cholesterol_mg=item.get("cholesterol_mg"),
            sodium_mg=item.get("sodium_mg"),
            is_archived=False,
        )
        db.add(food)
        db.flush()

        for p in portions_data:
            db.add(
                FoodPortion(
                    food_id=food.id,
                    label=p["label"],
                    gram_weight=p.get("gram_weight"),
                    serving_multiplier=p.get("serving_multiplier"),
                    is_default=bool(p.get("is_default", False)),
                )
            )

        for n_key, n_val in (item.get("nutrients") or {}).items():
            nutrient = nutrients_by_key.get(n_key)
            if nutrient is None or n_val is None:
                continue
            val = float(n_val)
            if val < 0:
                continue
            db.add(
                FoodNutrient(
                    food_id=food.id,
                    nutrient_id=nutrient.id,
                    amount_per_basis=val,
                )
            )

        sync_food_fts(db, food)
        existing_fdc_ids.add(fdc_id)
        inserted += 1

    db.commit()
    return inserted


def _normalize_usda_source(source: str | None, payload_key: str | None) -> str:
    if source in ("usda_foundation", "usda_sr_legacy"):
        return source
    if payload_key == "FoundationFoods":
        return "usda_foundation"
    if payload_key == "SRLegacyFoods":
        return "usda_sr_legacy"
    return "usda_sr_legacy"


def _extract_category(record: dict) -> str | None:
    cat = record.get("foodCategory")
    if isinstance(cat, dict):
        desc = cat.get("description")
        return str(desc).strip() if desc else None
    if isinstance(cat, str):
        return cat.strip() or None
    return None


def _build_portion_label(portion: dict) -> str:
    desc = portion.get("portionDescription")
    if desc and str(desc).strip():
        return str(desc).strip()[:255]

    parts: list[str] = []
    amount = portion.get("amount")
    if amount is not None:
        num = float(amount)
        parts.append(str(int(num)) if num.is_integer() else f"{num:g}")

    measure = portion.get("measureUnit")
    if isinstance(measure, dict):
        unit_name = str(measure.get("name") or "").strip()
        if unit_name and unit_name.lower() != "undetermined":
            parts.append(unit_name)

    modifier = str(portion.get("modifier") or "").strip()
    if modifier:
        parts.append(modifier)

    label = " ".join(parts).strip()
    if not label:
        gw = portion.get("gramWeight")
        label = f"{float(gw):g} g" if gw else "1 serving"
    return label[:255]


def _parse_usda_nutrients(
    raw_nutrients: list[dict],
    nutrients_by_usda_id: dict[int, Nutrient],
    nutrients_by_key: dict[str, Nutrient],
) -> tuple[dict[str, float], dict[int, float]]:
    core_values: dict[str, tuple[int, float]] = {}
    micro_primary: dict[int, float] = {}
    micro_fallback: dict[int, float] = {}

    for entry in raw_nutrients:
        nutrient_obj = entry.get("nutrient") or {}
        usda_id_raw = nutrient_obj.get("id")
        amount_raw = entry.get("amount")
        if usda_id_raw is None or amount_raw is None:
            continue
        try:
            usda_id = int(usda_id_raw)
            amount = float(amount_raw)
        except (TypeError, ValueError):
            continue
        if amount < 0:
            continue

        unit = normalize_unit(nutrient_obj.get("unitName"))

        # Core columns
        if usda_id in _CORE_USDA_MAP:
            attr, target_unit, priority = _CORE_USDA_MAP[usda_id]
            converted = convert_amount_unit(amount, unit, target_unit)
            if converted is not None:
                prev = core_values.get(attr)
                if prev is None or priority < prev[0]:
                    core_values[attr] = (priority, round(converted, 4))

        # Primary canonical micronutrients
        canonical = nutrients_by_usda_id.get(usda_id)
        if canonical is not None:
            converted = convert_amount_unit(amount, unit, canonical.unit)
            if converted is not None:
                micro_primary[canonical.id] = round(converted, 4)
            continue

        # Fallback canonical micronutrients (e.g., IU or older PUFA IDs)
        fallback = _MICRO_USDA_FALLBACKS.get(usda_id)
        if fallback is not None:
            key, iu_multiplier = fallback
            canonical = nutrients_by_key.get(key)
            if canonical is not None:
                if unit == "iu" and iu_multiplier is not None:
                    converted = amount * iu_multiplier
                else:
                    converted = convert_amount_unit(amount, unit, canonical.unit)
                if converted is not None:
                    micro_fallback[canonical.id] = round(converted, 4)

    micro_merged = dict(micro_fallback)
    micro_merged.update(micro_primary)
    core_flat = {attr: val for attr, (_prio, val) in core_values.items()}
    return core_flat, micro_merged


def _load_usda_records_from_path(path: Path) -> tuple[list[dict], str | None]:
    if not path.is_file():
        raise FileNotFoundError(f"USDA dataset file not found: {path}")

    if path.suffix.lower() == ".zip":
        with zipfile.ZipFile(path, "r") as zf:
            json_names = [n for n in zf.namelist() if n.lower().endswith(".json")]
            if not json_names:
                raise ValueError(f"No JSON file found inside zip: {path}")
            with zf.open(json_names[0], "r") as fh:
                data = json.load(fh)
    else:
        data = json.loads(path.read_text(encoding="utf-8"))

    if isinstance(data, list):
        return data, None
    if isinstance(data, dict):
        for key in ("FoundationFoods", "SRLegacyFoods"):
            if key in data and isinstance(data[key], list):
                return data[key], key
    raise ValueError(
        "Unsupported USDA JSON structure; expected FoundationFoods or SRLegacyFoods"
    )


def import_usda_json_file(db: Session, path: Path, source: str) -> int:
    """Import a USDA Foundation/SR Legacy JSON or ZIP dataset into the database.

    Upserts foods by fdc_id, stores portions and canonical micronutrients per 100g,
    and refreshes foods_fts. Returns count of imported/updated records.
    """
    seed_canonical_nutrients(db)
    nutrients_by_usda_id = get_nutrient_map_by_usda_id(db)
    nutrients_by_key = get_nutrient_map_by_key(db)

    records, payload_key = _load_usda_records_from_path(Path(path))
    resolved_source = _normalize_usda_source(source, payload_key)

    processed = 0
    for idx, record in enumerate(records, start=1):
        fdc_id_raw = record.get("fdcId")
        name = str(record.get("description") or "").strip()
        if fdc_id_raw is None or not name:
            continue
        fdc_id = int(fdc_id_raw)
        category = _extract_category(record)
        core, micros = _parse_usda_nutrients(
            record.get("foodNutrients") or [],
            nutrients_by_usda_id,
            nutrients_by_key,
        )

        # Parse portions
        portions_parsed: list[tuple[str, float]] = []
        for p in record.get("foodPortions") or []:
            gw = p.get("gramWeight")
            if gw is None:
                continue
            try:
                gram_weight = float(gw)
            except (TypeError, ValueError):
                continue
            if gram_weight <= 0:
                continue
            portions_parsed.append((_build_portion_label(p), round(gram_weight, 2)))

        default_label = portions_parsed[0][0] if portions_parsed else None
        default_gw = portions_parsed[0][1] if portions_parsed else None

        existing = db.scalar(select(Food).where(Food.fdc_id == fdc_id))
        if existing is None:
            food = Food(
                owner_user_id=None,
                source=resolved_source,
                name=name[:255],
                brand=None,
                category=category[:128] if category else None,
                barcode=None,
                fdc_id=fdc_id,
                basis_unit="g",
                basis_amount=100.0,
                serving_size_g=default_gw,
                serving_description=default_label,
                calories_kcal=core.get("calories_kcal", 0.0),
                protein_g=core.get("protein_g", 0.0),
                carbs_g=core.get("carbs_g", 0.0),
                fat_g=core.get("fat_g", 0.0),
                fiber_g=core.get("fiber_g"),
                sugar_g=core.get("sugar_g"),
                added_sugar_g=core.get("added_sugar_g"),
                saturated_fat_g=core.get("saturated_fat_g"),
                trans_fat_g=core.get("trans_fat_g"),
                cholesterol_mg=core.get("cholesterol_mg"),
                sodium_mg=core.get("sodium_mg"),
                is_archived=False,
            )
            db.add(food)
            db.flush()
        else:
            food = existing
            food.source = resolved_source
            food.name = name[:255]
            food.category = category[:128] if category else None
            food.basis_unit = "g"
            food.basis_amount = 100.0
            food.serving_size_g = default_gw
            food.serving_description = default_label
            food.calories_kcal = core.get("calories_kcal", 0.0)
            food.protein_g = core.get("protein_g", 0.0)
            food.carbs_g = core.get("carbs_g", 0.0)
            food.fat_g = core.get("fat_g", 0.0)
            food.fiber_g = core.get("fiber_g")
            food.sugar_g = core.get("sugar_g")
            food.added_sugar_g = core.get("added_sugar_g")
            food.saturated_fat_g = core.get("saturated_fat_g")
            food.trans_fat_g = core.get("trans_fat_g")
            food.cholesterol_mg = core.get("cholesterol_mg")
            food.sodium_mg = core.get("sodium_mg")
            food.is_archived = False
            food.portions.clear()
            food.nutrient_values.clear()
            db.flush()

        for p_idx, (label, gram_weight) in enumerate(portions_parsed):
            db.add(
                FoodPortion(
                    food_id=food.id,
                    label=label,
                    gram_weight=gram_weight,
                    serving_multiplier=None,
                    is_default=(p_idx == 0),
                )
            )

        for nutrient_id, amount_val in micros.items():
            db.add(
                FoodNutrient(
                    food_id=food.id,
                    nutrient_id=nutrient_id,
                    amount_per_basis=amount_val,
                )
            )

        processed += 1
        if idx % 500 == 0:
            db.flush()

    db.commit()
    rebuild_foods_fts(db)
    db.commit()
    return processed


def _discover_usda_dataset_urls(client: httpx.Client) -> list[tuple[str, str]]:
    foundation_url: str | None = None
    sr_legacy_url: str | None = None
    try:
        resp = client.get(USDA_DOWNLOAD_PAGE, timeout=30.0)
        resp.raise_for_status()
        html = resp.text
        foundation_matches = re.findall(
            r'(/fdc-datasets/FoodData_Central_foundation_food_json_[^"\']+\.zip)',
            html,
        )
        sr_matches = re.findall(
            r'(/fdc-datasets/FoodData_Central_sr_legacy_food_json_[^"\']+\.zip)',
            html,
        )
        if foundation_matches:
            foundation_url = f"https://fdc.nal.usda.gov{foundation_matches[0]}"
        if sr_matches:
            sr_legacy_url = f"https://fdc.nal.usda.gov{sr_matches[0]}"
    except Exception as exc:
        logger.warning("Could not parse USDA download page, using fallback URLs: %s", exc)

    return [
        ("usda_foundation", foundation_url or FALLBACK_FOUNDATION_URL),
        ("usda_sr_legacy", sr_legacy_url or FALLBACK_SR_LEGACY_URL),
    ]


def _download_file(client: httpx.Client, url: str, destination: Path) -> None:
    with client.stream("GET", url, timeout=180.0, follow_redirects=True) as resp:
        resp.raise_for_status()
        with destination.open("wb") as fh:
            for chunk in resp.iter_bytes(chunk_size=65536):
                fh.write(chunk)


def import_usda_from_web(db_factory: Callable[[], Session]) -> int:
    """Download official USDA Foundation + SR Legacy JSON zips and import them."""
    _set_status(
        state="running",
        message="Discovering USDA FoodData Central dataset URLs...",
        imported_count=0,
        started_at=_utcnow(),
        clear_finished=True,
    )
    total_imported = 0
    headers = {"User-Agent": "Ration/1.0 (self-hosted nutrition tracker)"}

    try:
        with tempfile.TemporaryDirectory(prefix="ration_usda_") as tmpdir:
            tmp_path = Path(tmpdir)
            with httpx.Client(headers=headers, follow_redirects=True) as client:
                datasets = _discover_usda_dataset_urls(client)
                for source, url in datasets:
                    filename = url.rsplit("/", 1)[-1]
                    zip_path = tmp_path / filename
                    _set_status(
                        message=f"Downloading {filename}...",
                        imported_count=total_imported,
                    )
                    _download_file(client, url, zip_path)
                    _set_status(
                        message=f"Importing {source} from {filename}...",
                        imported_count=total_imported,
                    )
                    with db_factory() as db:
                        count = import_usda_json_file(db, zip_path, source=source)
                    total_imported += count
                    _set_status(
                        message=f"Imported {total_imported} USDA foods so far...",
                        imported_count=total_imported,
                    )
    except Exception as exc:
        logger.exception("USDA web import failed")
        _set_status(
            state="error",
            message=f"USDA import failed: {exc}",
            imported_count=total_imported,
            finished_at=_utcnow(),
        )
        raise

    _set_status(
        state="completed",
        message=f"Imported {total_imported} USDA foods.",
        imported_count=total_imported,
        finished_at=_utcnow(),
    )
    return total_imported


def start_background_usda_import(
    db: Session,
    db_factory: Callable[[], Session],
) -> tuple[UsdaImportStatus, bool]:
    """Start USDA import in a daemon thread if not already running.

    Returns (status, started_new_thread).
    """
    with _STATUS_LOCK:
        if _IMPORT_STATE["state"] == "running":
            already_running = True
        else:
            already_running = False
            _IMPORT_STATE["state"] = "running"
            _IMPORT_STATE["message"] = "Starting USDA import..."
            _IMPORT_STATE["imported_count"] = 0
            _IMPORT_STATE["started_at"] = _utcnow()
            _IMPORT_STATE["finished_at"] = None

    if not already_running:
        def _runner() -> None:
            try:
                import_usda_from_web(db_factory)
            except Exception:
                # Status is already recorded inside import_usda_from_web.
                pass

        thread = threading.Thread(target=_runner, name="usda-import", daemon=True)
        thread.start()

    return get_import_status(db), not already_running
