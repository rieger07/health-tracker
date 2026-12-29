from __future__ import annotations

import gc
import io
import json
import logging
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from collections import deque
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import TextIO

import httpx
from sqlalchemy import delete, func, insert, select, text, update
from sqlalchemy.orm import Session

from app.config import settings
from app.database import sync_food_fts
from app.models.food import Food, FoodNutrient, FoodPortion
from app.schemas.foods import UsdaImportStatus
from app.services.nutrients import (
    convert_amount_unit,
    get_nutrient_map_by_key,
    get_nutrient_map_by_usda_id,
    normalize_unit,
    seed_canonical_nutrients,
)

logger = logging.getLogger(__name__)

BACKEND_ROOT = Path(__file__).resolve().parent.parent.parent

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
) -> dict[str, object]:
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
        return dict(_IMPORT_STATE)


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
    nutrients_by_usda_id: dict[int, tuple[int, str]],
    nutrients_by_key: dict[str, tuple[int, str]],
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
            canonical_id, canonical_unit = canonical
            converted = convert_amount_unit(amount, unit, canonical_unit)
            if converted is not None:
                micro_primary[canonical_id] = round(converted, 4)
            continue

        # Fallback canonical micronutrients (e.g., IU or older PUFA IDs)
        fallback = _MICRO_USDA_FALLBACKS.get(usda_id)
        if fallback is not None:
            key, iu_multiplier = fallback
            canonical = nutrients_by_key.get(key)
            if canonical is not None:
                canonical_id, canonical_unit = canonical
                if unit == "iu" and iu_multiplier is not None:
                    converted = amount * iu_multiplier
                else:
                    converted = convert_amount_unit(amount, unit, canonical_unit)
                if converted is not None:
                    micro_fallback[canonical_id] = round(converted, 4)

    micro_merged = dict(micro_fallback)
    micro_merged.update(micro_primary)
    core_flat = {attr: val for attr, (_prio, val) in core_values.items()}
    return core_flat, micro_merged


_BUFFER_COMPACT_THRESHOLD = 65536


def _skip_ws(
    stream: TextIO,
    buf: str,
    pos: int,
    chunk_size: int,
    eof: bool,
) -> tuple[str, int, bool]:
    buf_len = len(buf)
    while True:
        while pos < buf_len and buf[pos] in " \t\r\n":
            pos += 1
        if pos < buf_len:
            return buf, pos, eof
        if eof:
            return "", 0, True
        chunk = stream.read(chunk_size)
        if not chunk:
            return "", 0, True
        buf = chunk
        buf_len = len(buf)
        pos = 0


def _raw_decode_stream(
    decoder: json.JSONDecoder,
    stream: TextIO,
    buf: str,
    pos: int,
    chunk_size: int,
    eof: bool,
) -> tuple[object, str, int, bool]:
    while True:
        buf, pos, eof = _skip_ws(stream, buf, pos, chunk_size, eof)
        if pos >= len(buf):
            raise ValueError("Unexpected end of JSON input")
        try:
            obj, end_pos = decoder.raw_decode(buf, pos)
        except json.JSONDecodeError as exc:
            if eof:
                raise ValueError(f"Invalid JSON input: {exc}") from exc
            more = stream.read(chunk_size)
            if not more:
                eof = True
            elif pos >= _BUFFER_COMPACT_THRESHOLD:
                buf = buf[pos:] + more
                pos = 0
            else:
                buf += more
            continue

        # Guard against splitting a JSON number across chunk boundaries.
        if (
            end_pos == len(buf)
            and not eof
            and isinstance(obj, (int, float))
            and not isinstance(obj, bool)
        ):
            more = stream.read(chunk_size)
            if not more:
                return obj, buf, end_pos, True
            if pos >= _BUFFER_COMPACT_THRESHOLD:
                buf = buf[pos:] + more
                pos = 0
            else:
                buf += more
            continue

        return obj, buf, end_pos, eof


def _iter_usda_records_from_stream(
    stream: TextIO,
    *,
    chunk_size: int = 262144,
) -> tuple[str | None, Iterator[dict]]:
    """Stream USDA food records one dict at a time from a text stream."""
    if chunk_size < 1:
        raise ValueError("chunk_size must be >= 1")

    decoder = json.JSONDecoder()
    buf = ""
    pos = 0
    eof = False
    payload_key: str | None = None

    buf, pos, eof = _skip_ws(stream, buf, pos, chunk_size, eof)
    if pos < len(buf) and buf[pos] == "\ufeff":
        pos += 1
        buf, pos, eof = _skip_ws(stream, buf, pos, chunk_size, eof)
    if pos >= len(buf):
        raise ValueError("Unsupported USDA JSON structure; empty input")

    first_char = buf[pos]
    if first_char == "[":
        payload_key = None
        pos += 1
    elif first_char == "{":
        pos += 1
        while True:
            buf, pos, eof = _skip_ws(stream, buf, pos, chunk_size, eof)
            if pos >= len(buf):
                raise ValueError("Unexpected end of JSON input in top-level object")
            if buf[pos] == "}":
                raise ValueError(
                    "Unsupported USDA JSON structure; expected FoundationFoods or SRLegacyFoods"
                )
            key, buf, pos, eof = _raw_decode_stream(
                decoder, stream, buf, pos, chunk_size, eof
            )
            if not isinstance(key, str):
                raise ValueError("Expected string key in top-level JSON object")

            buf, pos, eof = _skip_ws(stream, buf, pos, chunk_size, eof)
            if pos >= len(buf) or buf[pos] != ":":
                raise ValueError(f"Expected ':' after top-level key '{key}'")
            pos += 1

            buf, pos, eof = _skip_ws(stream, buf, pos, chunk_size, eof)
            if pos >= len(buf):
                raise ValueError(f"Unexpected end of JSON input after key '{key}'")

            if key in ("FoundationFoods", "SRLegacyFoods"):
                if buf[pos] != "[":
                    raise ValueError(
                        f"Unsupported USDA JSON structure; expected array for '{key}'"
                    )
                payload_key = key
                pos += 1
                break

            # Skip unrelated top-level metadata keys.
            _val, buf, pos, eof = _raw_decode_stream(
                decoder, stream, buf, pos, chunk_size, eof
            )
            if pos >= _BUFFER_COMPACT_THRESHOLD:
                buf = buf[pos:]
                pos = 0

            buf, pos, eof = _skip_ws(stream, buf, pos, chunk_size, eof)
            if pos >= len(buf):
                raise ValueError("Unexpected end of JSON input in top-level object")
            if buf[pos] == ",":
                pos += 1
                continue
            if buf[pos] == "}":
                raise ValueError(
                    "Unsupported USDA JSON structure; expected FoundationFoods or SRLegacyFoods"
                )
            raise ValueError("Expected ',' or '}' in top-level JSON object")
    else:
        raise ValueError(
            "Unsupported USDA JSON structure; expected FoundationFoods or SRLegacyFoods"
        )

    def _record_generator() -> Iterator[dict]:
        nonlocal buf, pos, eof
        first_item = True
        while True:
            buf, pos, eof = _skip_ws(stream, buf, pos, chunk_size, eof)
            if pos >= len(buf):
                raise ValueError("Unexpected end of JSON input before closing ']'")
            if buf[pos] == "]":
                return
            if not first_item:
                if buf[pos] != ",":
                    raise ValueError("Expected ',' or ']' in USDA food array")
                pos += 1
                buf, pos, eof = _skip_ws(stream, buf, pos, chunk_size, eof)
                if pos >= len(buf):
                    raise ValueError("Unexpected end of JSON input after ','")
            first_item = False
            item, buf, pos, eof = _raw_decode_stream(
                decoder, stream, buf, pos, chunk_size, eof
            )
            if pos >= _BUFFER_COMPACT_THRESHOLD:
                buf = buf[pos:]
                pos = 0
            if isinstance(item, dict):
                yield item

    return payload_key, _record_generator()


@contextmanager
def _open_usda_records(
    path: Path,
    *,
    chunk_size: int = 262144,
) -> Iterator[tuple[str | None, Iterator[dict]]]:
    if not path.is_file():
        raise FileNotFoundError(f"USDA dataset file not found: {path}")

    if path.suffix.lower() == ".zip":
        with zipfile.ZipFile(path, "r") as zf:
            json_names = [n for n in zf.namelist() if n.lower().endswith(".json")]
            if not json_names:
                raise ValueError(f"No JSON file found inside zip: {path}")
            with zf.open(json_names[0], "r") as raw_fh:
                with io.TextIOWrapper(raw_fh, encoding="utf-8-sig") as text_fh:
                    yield _iter_usda_records_from_stream(
                        text_fh, chunk_size=chunk_size
                    )
    else:
        with path.open("r", encoding="utf-8-sig") as text_fh:
            yield _iter_usda_records_from_stream(text_fh, chunk_size=chunk_size)


def _sync_batch_fts(db: Session, fts_rows: list[dict[str, object]]) -> None:
    if not fts_rows:
        return
    delete_params = [{"food_id": int(row["food_id"])} for row in fts_rows]
    db.execute(
        text("DELETE FROM foods_fts WHERE food_id = :food_id"),
        delete_params,
    )
    db.execute(
        text(
            "INSERT INTO foods_fts(food_id, name, brand, category) "
            "VALUES (:food_id, :name, :brand, :category)"
        ),
        fts_rows,
    )


def _flush_usda_batch(
    db: Session,
    raw_batch: list[dict],
    *,
    resolved_source: str,
    existing_by_fdc: dict[int, int],
    nutrients_by_usda_id: dict[int, tuple[int, str]],
    nutrients_by_key: dict[str, tuple[int, str]],
) -> int:
    parsed_by_fdc: dict[int, dict[str, object]] = {}

    for record in raw_batch:
        fdc_id_raw = record.get("fdcId")
        name = str(record.get("description") or "").strip()
        if fdc_id_raw is None or not name:
            continue
        fdc_id = int(fdc_id_raw)
        category = _extract_category(record)
        truncated_name = name[:255]
        truncated_category = category[:128] if category else None

        core, micros = _parse_usda_nutrients(
            record.get("foodNutrients") or [],
            nutrients_by_usda_id,
            nutrients_by_key,
        )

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

        parsed_by_fdc[fdc_id] = {
            "fdc_id": fdc_id,
            "name": truncated_name,
            "category": truncated_category,
            "default_label": default_label,
            "default_gw": default_gw,
            "core": core,
            "micros": micros,
            "portions": portions_parsed,
        }

    if not parsed_by_fdc:
        return 0

    new_foods: list[Food] = []
    new_items: list[dict[str, object]] = []
    updated_ids: list[int] = []
    updated_items: list[dict[str, object]] = []
    now = _utcnow()

    for fdc_id, item in parsed_by_fdc.items():
        core = item["core"]  # type: ignore[assignment]
        existing_id = existing_by_fdc.get(fdc_id)
        if existing_id is None:
            food = Food(
                owner_user_id=None,
                source=resolved_source,
                name=item["name"],  # type: ignore[arg-type]
                brand=None,
                category=item["category"],  # type: ignore[arg-type]
                barcode=None,
                fdc_id=fdc_id,
                basis_unit="g",
                basis_amount=100.0,
                serving_size_g=item["default_gw"],  # type: ignore[arg-type]
                serving_description=item["default_label"],  # type: ignore[arg-type]
                calories_kcal=core.get("calories_kcal", 0.0),  # type: ignore[union-attr]
                protein_g=core.get("protein_g", 0.0),  # type: ignore[union-attr]
                carbs_g=core.get("carbs_g", 0.0),  # type: ignore[union-attr]
                fat_g=core.get("fat_g", 0.0),  # type: ignore[union-attr]
                fiber_g=core.get("fiber_g"),  # type: ignore[union-attr]
                sugar_g=core.get("sugar_g"),  # type: ignore[union-attr]
                added_sugar_g=core.get("added_sugar_g"),  # type: ignore[union-attr]
                saturated_fat_g=core.get("saturated_fat_g"),  # type: ignore[union-attr]
                trans_fat_g=core.get("trans_fat_g"),  # type: ignore[union-attr]
                cholesterol_mg=core.get("cholesterol_mg"),  # type: ignore[union-attr]
                sodium_mg=core.get("sodium_mg"),  # type: ignore[union-attr]
                is_archived=False,
                created_at=now,
                updated_at=now,
            )
            new_foods.append(food)
            new_items.append(item)
        else:
            item["food_id"] = existing_id
            updated_ids.append(existing_id)
            updated_items.append(item)

    if new_foods:
        db.add_all(new_foods)
        db.flush()
        for food, item in zip(new_foods, new_items, strict=True):
            fid = int(food.id)
            item["food_id"] = fid
            existing_by_fdc[int(item["fdc_id"])] = fid  # type: ignore[arg-type]

    if updated_ids:
        for item in updated_items:
            core = item["core"]  # type: ignore[assignment]
            db.execute(
                update(Food)
                .where(Food.id == int(item["food_id"]))  # type: ignore[arg-type]
                .values(
                    source=resolved_source,
                    name=item["name"],
                    category=item["category"],
                    basis_unit="g",
                    basis_amount=100.0,
                    serving_size_g=item["default_gw"],
                    serving_description=item["default_label"],
                    calories_kcal=core.get("calories_kcal", 0.0),  # type: ignore[union-attr]
                    protein_g=core.get("protein_g", 0.0),  # type: ignore[union-attr]
                    carbs_g=core.get("carbs_g", 0.0),  # type: ignore[union-attr]
                    fat_g=core.get("fat_g", 0.0),  # type: ignore[union-attr]
                    fiber_g=core.get("fiber_g"),  # type: ignore[union-attr]
                    sugar_g=core.get("sugar_g"),  # type: ignore[union-attr]
                    added_sugar_g=core.get("added_sugar_g"),  # type: ignore[union-attr]
                    saturated_fat_g=core.get("saturated_fat_g"),  # type: ignore[union-attr]
                    trans_fat_g=core.get("trans_fat_g"),  # type: ignore[union-attr]
                    cholesterol_mg=core.get("cholesterol_mg"),  # type: ignore[union-attr]
                    sodium_mg=core.get("sodium_mg"),  # type: ignore[union-attr]
                    is_archived=False,
                    updated_at=now,
                )
            )
        db.execute(delete(FoodNutrient).where(FoodNutrient.food_id.in_(updated_ids)))

    existing_portions_by_food: dict[int, list[tuple[int, str, float | None]]] = {}
    if updated_ids:
        for pid, fid, label, gram_weight in db.execute(
            select(
                FoodPortion.id,
                FoodPortion.food_id,
                FoodPortion.label,
                FoodPortion.gram_weight,
            ).where(FoodPortion.food_id.in_(updated_ids))
        ).all():
            existing_portions_by_food.setdefault(int(fid), []).append(
                (
                    int(pid),
                    str(label),
                    float(gram_weight) if gram_weight is not None else None,
                )
            )

    all_batch_items = new_items + updated_items
    updated_id_set = set(updated_ids)
    portion_rows: list[dict[str, object]] = []
    portion_updates: list[dict[str, object]] = []
    obsolete_portion_ids: list[int] = []
    nutrient_rows: list[dict[str, object]] = []
    fts_rows: list[dict[str, object]] = []

    for item in all_batch_items:
        fid = int(item["food_id"])  # type: ignore[arg-type]
        new_portions: list[tuple[str, float]] = item["portions"]  # type: ignore[assignment]
        if fid in updated_id_set:
            existing_list = existing_portions_by_food.get(fid, [])
            used_ids: set[int] = set()
            for p_idx, (label, gram_weight) in enumerate(new_portions):
                norm_label = label.strip().lower()
                matched_id: int | None = None
                for ex_id, ex_label, _ex_gw in existing_list:
                    if ex_id not in used_ids and ex_label.strip().lower() == norm_label:
                        matched_id = ex_id
                        break
                if matched_id is None:
                    best_diff = 0.5
                    for ex_id, _ex_label, ex_gw in existing_list:
                        if ex_id in used_ids or ex_gw is None:
                            continue
                        diff = abs(ex_gw - gram_weight)
                        if diff <= best_diff:
                            best_diff = diff
                            matched_id = ex_id
                if matched_id is not None:
                    used_ids.add(matched_id)
                    portion_updates.append(
                        {
                            "portion_id": matched_id,
                            "label": label,
                            "gram_weight": gram_weight,
                            "serving_multiplier": None,
                            "is_default": (p_idx == 0),
                        }
                    )
                else:
                    portion_rows.append(
                        {
                            "food_id": fid,
                            "label": label,
                            "gram_weight": gram_weight,
                            "serving_multiplier": None,
                            "is_default": (p_idx == 0),
                        }
                    )
            for ex_id, _ex_label, _ex_gw in existing_list:
                if ex_id not in used_ids:
                    obsolete_portion_ids.append(ex_id)
        else:
            for p_idx, (label, gram_weight) in enumerate(new_portions):
                portion_rows.append(
                    {
                        "food_id": fid,
                        "label": label,
                        "gram_weight": gram_weight,
                        "serving_multiplier": None,
                        "is_default": (p_idx == 0),
                    }
                )
        for nutrient_id, amount_val in item["micros"].items():  # type: ignore[union-attr]
            nutrient_rows.append(
                {
                    "food_id": fid,
                    "nutrient_id": int(nutrient_id),
                    "amount_per_basis": amount_val,
                }
            )
        fts_rows.append(
            {
                "food_id": fid,
                "name": str(item["name"]),
                "brand": "",
                "category": str(item["category"] or ""),
            }
        )

    for upd in portion_updates:
        db.execute(
            update(FoodPortion)
            .where(FoodPortion.id == int(upd["portion_id"]))  # type: ignore[arg-type]
            .values(
                label=upd["label"],
                gram_weight=upd["gram_weight"],
                serving_multiplier=upd["serving_multiplier"],
                is_default=upd["is_default"],
            )
        )
    if obsolete_portion_ids:
        db.execute(delete(FoodPortion).where(FoodPortion.id.in_(obsolete_portion_ids)))
    if portion_rows:
        db.execute(insert(FoodPortion), portion_rows)
    if nutrient_rows:
        db.execute(insert(FoodNutrient), nutrient_rows)
    _sync_batch_fts(db, fts_rows)

    db.commit()
    db.expunge_all()
    return len(all_batch_items)


def import_usda_json_file(
    db: Session,
    path: Path,
    source: str,
    *,
    batch_size: int = 100,
    yield_seconds: float = 0.0,
    progress_callback: Callable[[int, int | None], None] | None = None,
    chunk_size: int = 262144,
) -> int:
    """Stream-import a USDA Foundation/SR Legacy JSON or ZIP dataset in small batches.

    Streams one JSON object at a time without loading the full dataset into memory,
    upserts foods by fdc_id, bulk-replaces portions and canonical micronutrients
    per 100g, incrementally updates foods_fts per batch, and commits each batch.
    """
    if batch_size < 1:
        raise ValueError("batch_size must be >= 1")

    seed_canonical_nutrients(db)
    # Snapshot plain (id, unit) tuples so expunge_all() between batches never
    # causes DetachedInstanceError on expired Nutrient ORM instances.
    nutrients_by_usda_id: dict[int, tuple[int, str]] = {
        usda_id: (int(n.id), str(n.unit))
        for usda_id, n in get_nutrient_map_by_usda_id(db).items()
    }
    nutrients_by_key: dict[str, tuple[int, str]] = {
        key: (int(n.id), str(n.unit))
        for key, n in get_nutrient_map_by_key(db).items()
    }

    existing_by_fdc: dict[int, int] = {
        int(fdc_id): int(food_id)
        for fdc_id, food_id in db.execute(
            select(Food.fdc_id, Food.id).where(Food.fdc_id.is_not(None))
        ).all()
    }

    processed = 0
    batch_count = 0
    raw_batch: list[dict] = []

    with _open_usda_records(Path(path), chunk_size=chunk_size) as (
        payload_key,
        records_iter,
    ):
        resolved_source = _normalize_usda_source(source, payload_key)

        for record in records_iter:
            raw_batch.append(record)
            if len(raw_batch) >= batch_size:
                added = _flush_usda_batch(
                    db,
                    raw_batch,
                    resolved_source=resolved_source,
                    existing_by_fdc=existing_by_fdc,
                    nutrients_by_usda_id=nutrients_by_usda_id,
                    nutrients_by_key=nutrients_by_key,
                )
                raw_batch.clear()
                batch_count += 1
                if batch_count % 5 == 0:
                    gc.collect()
                if added:
                    processed += added
                    if progress_callback is not None:
                        progress_callback(processed, None)
                if yield_seconds > 0:
                    time.sleep(yield_seconds)

        if raw_batch:
            added = _flush_usda_batch(
                db,
                raw_batch,
                resolved_source=resolved_source,
                existing_by_fdc=existing_by_fdc,
                nutrients_by_usda_id=nutrients_by_usda_id,
                nutrients_by_key=nutrients_by_key,
            )
            raw_batch.clear()
            batch_count += 1
            if batch_count % 5 == 0:
                gc.collect()
            if added:
                processed += added
                if progress_callback is not None:
                    progress_callback(processed, None)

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


def _select_download_temp_parent() -> Path | None:
    candidate = Path(settings.DATABASE_PATH).expanduser().resolve().parent
    if candidate.is_dir() and os.access(candidate, os.W_OK):
        return candidate
    return None


def import_usda_from_web(
    db_factory: Callable[[], Session],
    *,
    progress_emitter: Callable[[dict], None] | None = None,
) -> int:
    """Download official USDA Foundation + SR Legacy JSON zips and import them."""

    def _emit(
        *,
        state: str | None = None,
        message: str | None = None,
        imported_count: int | None = None,
        started_at: datetime | None = None,
        finished_at: datetime | None = None,
        clear_finished: bool = False,
    ) -> None:
        snapshot = _set_status(
            state=state,
            message=message,
            imported_count=imported_count,
            started_at=started_at,
            finished_at=finished_at,
            clear_finished=clear_finished,
        )
        if progress_emitter is not None:
            progress_emitter(
                {
                    "state": snapshot["state"],
                    "message": snapshot["message"],
                    "imported_count": int(snapshot["imported_count"]),  # type: ignore[arg-type]
                }
            )

    _emit(
        state="running",
        message="Discovering USDA FoodData Central dataset URLs...",
        imported_count=0,
        started_at=_utcnow(),
        clear_finished=True,
    )
    total_imported = 0
    headers = {"User-Agent": "Ration/1.0 (self-hosted nutrition tracker)"}

    try:
        temp_parent = _select_download_temp_parent()
        with tempfile.TemporaryDirectory(
            prefix=".tmp_usda_", dir=temp_parent
        ) as tmpdir:
            tmp_path = Path(tmpdir)
            with httpx.Client(headers=headers, follow_redirects=True) as client:
                datasets = _discover_usda_dataset_urls(client)
                for source, url in datasets:
                    filename = url.rsplit("/", 1)[-1]
                    zip_path = tmp_path / filename
                    _emit(
                        state="running",
                        message=f"Downloading {filename}...",
                        imported_count=total_imported,
                    )
                    _download_file(client, url, zip_path)
                    _emit(
                        state="running",
                        message=f"Importing {source} from {filename}...",
                        imported_count=total_imported,
                    )

                    def _on_batch_progress(
                        batch_processed: int,
                        batch_total: int | None,
                        _source: str = source,
                        _base: int = total_imported,
                    ) -> None:
                        if batch_total is None:
                            msg = f"Importing {_source} ({batch_processed} foods)..."
                        else:
                            msg = f"Importing {_source} ({batch_processed}/{batch_total})..."
                        _emit(
                            state="running",
                            message=msg,
                            imported_count=_base + batch_processed,
                        )

                    with db_factory() as db:
                        count = import_usda_json_file(
                            db,
                            zip_path,
                            source=source,
                            yield_seconds=0.01,
                            progress_callback=_on_batch_progress,
                        )
                    total_imported += count
                    _emit(
                        state="running",
                        message=f"Imported {total_imported} USDA foods so far...",
                        imported_count=total_imported,
                    )
    except Exception as exc:
        logger.exception("USDA web import failed")
        _emit(
            state="error",
            message=f"USDA import failed: {exc}",
            imported_count=total_imported,
            finished_at=_utcnow(),
        )
        raise

    _emit(
        state="completed",
        message=f"Imported {total_imported} USDA foods.",
        imported_count=total_imported,
        finished_at=_utcnow(),
    )
    return total_imported


def _apply_progress_event(event: dict[str, object]) -> None:
    raw_state = event.get("state")
    state = (
        str(raw_state)
        if raw_state in ("idle", "running", "completed", "error")
        else None
    )
    raw_message = event.get("message")
    message = str(raw_message) if raw_message is not None else None
    raw_count = event.get("imported_count")
    imported_count: int | None = None
    if raw_count is not None:
        try:
            imported_count = int(raw_count)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            imported_count = None

    finished_at = _utcnow() if state in ("completed", "error") else None
    _set_status(
        state=state,
        message=message,
        imported_count=imported_count,
        finished_at=finished_at,
    )


def start_background_usda_import(
    db: Session,
    db_factory: Callable[[], Session],
) -> tuple[UsdaImportStatus, bool]:
    """Start USDA import in an isolated subprocess if not already running.

    Running in a separate Python process prevents CPU-heavy JSON parsing from
    blocking Uvicorn's event loop / GIL while serving API requests.

    Returns (status, started_new_process).
    """
    del db_factory  # kept for backwards-compatible caller signature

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

    if already_running:
        return get_import_status(db), False

    env = os.environ.copy()
    env["DATABASE_PATH"] = settings.DATABASE_PATH

    try:
        proc = subprocess.Popen(
            [sys.executable, "-m", "app.cli", "import-usda", "--progress-json"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
            env=env,
            cwd=str(BACKEND_ROOT),
        )
    except Exception as exc:
        logger.exception("Failed to launch USDA import subprocess")
        _set_status(
            state="error",
            message=f"Failed to start USDA import subprocess: {exc}",
            finished_at=_utcnow(),
        )
        return get_import_status(db), False

    stderr_tail: deque[str] = deque(maxlen=20)

    def _drain_stderr() -> None:
        if proc.stderr is None:
            return
        try:
            for line in proc.stderr:
                stripped = line.strip()
                if stripped:
                    stderr_tail.append(stripped)
        finally:
            proc.stderr.close()

    def _watch_stdout() -> None:
        try:
            if proc.stdout is not None:
                try:
                    for line in proc.stdout:
                        stripped = line.strip()
                        if not stripped:
                            continue
                        try:
                            event = json.loads(stripped)
                        except json.JSONDecodeError:
                            logger.warning("USDA import non-JSON stdout: %s", stripped)
                            continue
                        if isinstance(event, dict):
                            _apply_progress_event(event)
                finally:
                    proc.stdout.close()

            rc = proc.wait()
            stderr_thread.join(timeout=2.0)

            with _STATUS_LOCK:
                current_state = _IMPORT_STATE["state"]
                current_count = int(_IMPORT_STATE["imported_count"])  # type: ignore[arg-type]
                if rc == 0:
                    if current_state != "completed":
                        _IMPORT_STATE["state"] = "completed"
                        _IMPORT_STATE["message"] = f"Imported {current_count} USDA foods."
                    if _IMPORT_STATE["finished_at"] is None:
                        _IMPORT_STATE["finished_at"] = _utcnow()
                else:
                    if current_state != "error":
                        detail = (
                            stderr_tail[-1]
                            if stderr_tail
                            else f"subprocess exited with code {rc}"
                        )
                        _IMPORT_STATE["state"] = "error"
                        _IMPORT_STATE["message"] = f"USDA import failed: {detail}"
                    if _IMPORT_STATE["finished_at"] is None:
                        _IMPORT_STATE["finished_at"] = _utcnow()
        except Exception as exc:
            logger.exception("Error monitoring USDA import subprocess")
            _set_status(
                state="error",
                message=f"USDA import monitor failed: {exc}",
                finished_at=_utcnow(),
            )

    stderr_thread = threading.Thread(
        target=_drain_stderr, name="usda-import-stderr", daemon=True
    )
    stdout_thread = threading.Thread(
        target=_watch_stdout, name="usda-import-stdout", daemon=True
    )
    stderr_thread.start()
    stdout_thread.start()

    return get_import_status(db), True
