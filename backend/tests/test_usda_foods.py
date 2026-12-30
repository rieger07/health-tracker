from __future__ import annotations

import io
import json
import time
import zipfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.models.food import Food, FoodNutrient, FoodPortion, Nutrient
from app.models.log import FoodLog
from app.models.user import User
from app.services import usda_import
from app.services.nutrients import (
    compute_percent_dv,
    dv_to_amount,
    get_nutrient_map_by_key,
    get_nutrient_map_by_usda_id,
    seed_canonical_nutrients,
)
from app.services.usda_import import (
    _reset_import_status_for_tests,
    get_import_status,
    import_usda_json_file,
    seed_starter_foods,
    start_background_usda_import,
)


def test_canonical_nutrients_seed_idempotent_and_dv_helpers(db_session: Session) -> None:
    inserted_first = seed_canonical_nutrients(db_session)
    assert inserted_first >= 30

    inserted_second = seed_canonical_nutrients(db_session)
    assert inserted_second == 0

    total = db_session.scalar(select(func.count(Nutrient.id)))
    assert total == inserted_first

    by_key = get_nutrient_map_by_key(db_session)
    by_usda = get_nutrient_map_by_usda_id(db_session)
    assert "vitamin_d" in by_key
    assert "calcium" in by_key
    assert 1114 in by_usda
    assert by_usda[1114].key == "vitamin_d"
    assert "sugar_alcohols" in by_key
    assert by_key["sugar_alcohols"].usda_nutrient_id == 1086
    assert by_key["sugar_alcohols"].off_key == "polyols"
    assert by_usda[1086].key == "sugar_alcohols"
    assert "allulose" in by_key
    assert by_key["allulose"].usda_nutrient_id is None
    assert by_key["allulose"].off_key == "allulose"
    assert "fructose" in by_key
    assert by_key["fructose"].usda_nutrient_id == 1012
    assert by_key["fructose"].off_key == "fructose"
    assert by_usda[1012].key == "fructose"

    vit_d_amt = dv_to_amount("vitamin_d", 25.0)
    assert vit_d_amt == (5.0, "ug")
    iron_amt = dv_to_amount("iron", 10.0)
    assert iron_amt == (1.8, "mg")
    assert dv_to_amount("unknown_nutrient", 50.0) is None
    assert dv_to_amount("omega_3_epa", 50.0) is None

    assert compute_percent_dv(by_key["vitamin_d"], 5.0) == 25.0
    assert compute_percent_dv(by_key["omega_3_epa"], 1.0) is None


def test_starter_foods_seed_idempotent_search_and_ranking(
    db_session: Session,
    auth_client,
) -> None:
    added_first = seed_starter_foods(db_session)
    assert added_first >= 80
    added_second = seed_starter_foods(db_session)
    assert added_second == 0

    client: TestClient = auth_client(email="searcher@example.com")

    # Standard searches
    res_chicken = client.get("/api/foods/search", params={"q": "chicken breast"})
    assert res_chicken.status_code == 200
    chicken_items = res_chicken.json()
    assert len(chicken_items) >= 2
    assert chicken_items[0]["source"] == "usda_foundation"
    assert "chicken breast" in chicken_items[0]["name"].lower()

    res_carrot = client.get("/api/foods/search", params={"q": "carrot"})
    assert res_carrot.status_code == 200
    assert any("carrot" in item["name"].lower() for item in res_carrot.json())

    # Special characters must not trigger FTS5 syntax error
    res_special = client.get("/api/foods/search", params={"q": "mac & cheese (sharp)"})
    assert res_special.status_code == 200
    assert isinstance(res_special.json(), list)

    res_punct = client.get("/api/foods/search", params={"q": 'chicken\'s "raw" --- *'})
    assert res_punct.status_code == 200

    # Alias route used by frontend client
    res_alias = client.get("/api/foods", params={"q": "salmon"})
    assert res_alias.status_code == 200
    assert len(res_alias.json()) >= 1

    # Ranking order: usda_foundation > usda_sr_legacy > custom > gemini_label
    custom_food = client.post(
        "/api/foods",
        json={
            "name": "Carrot Custom Cake",
            "source": "custom",
            "calories_kcal": 250,
            "protein_g": 4,
            "carbs_g": 35,
            "fat_g": 10,
        },
    )
    assert custom_food.status_code == 201

    gemini_food = client.post(
        "/api/foods",
        json={
            "name": "Carrot Label Muffin",
            "source": "gemini_label",
            "calories_kcal": 210,
            "protein_g": 3,
            "carbs_g": 30,
            "fat_g": 8,
        },
    )
    assert gemini_food.status_code == 201

    # Add a SR Legacy carrot food
    sr_carrot = Food(
        owner_user_id=None,
        source="usda_sr_legacy",
        name="Carrot, Cooked, Boiled",
        category="Vegetables",
        fdc_id=9990001,
        basis_unit="g",
        basis_amount=100.0,
        calories_kcal=35,
        protein_g=0.8,
        carbs_g=8.2,
        fat_g=0.2,
    )
    db_session.add(sr_carrot)
    db_session.commit()
    from app.database import sync_food_fts

    sync_food_fts(db_session, sr_carrot)
    db_session.commit()

    ranked = client.get("/api/foods/search", params={"q": "carrot", "limit": 20}).json()
    sources_in_order = [item["source"] for item in ranked]
    assert sources_in_order.index("usda_foundation") < sources_in_order.index("usda_sr_legacy")
    assert sources_in_order.index("usda_sr_legacy") < sources_in_order.index("custom")
    assert sources_in_order.index("custom") < sources_in_order.index("gemini_label")


def test_import_usda_json_and_zip_fixture(db_session: Session, tmp_path: Path) -> None:
    payload = {
        "FoundationFoods": [
            {
                "fdcId": 8881001,
                "description": "Blueberry Test Raw",
                "foodCategory": {"description": "Fruits and Fruit Juices"},
                "foodNutrients": [
                    {"nutrient": {"id": 1008, "unitName": "kcal"}, "amount": 57.0},
                    {"nutrient": {"id": 1003, "unitName": "g"}, "amount": 0.74},
                    {"nutrient": {"id": 1004, "unitName": "g"}, "amount": 0.33},
                    {"nutrient": {"id": 1005, "unitName": "g"}, "amount": 14.5},
                    {"nutrient": {"id": 1079, "unitName": "g"}, "amount": 2.4},
                    {"nutrient": {"id": 1093, "unitName": "mg"}, "amount": 1.0},
                    {"nutrient": {"id": 1162, "unitName": "mg"}, "amount": 9.7},
                    {"nutrient": {"id": 1114, "unitName": "µg"}, "amount": 0.5},
                    # mg passed for ug nutrient should convert to ug
                    {"nutrient": {"id": 1185, "unitName": "mg"}, "amount": 0.0193},
                ],
                "foodPortions": [
                    {
                        "amount": 1.0,
                        "modifier": "cup",
                        "gramWeight": 148.0,
                        "measureUnit": {"name": "undetermined"},
                    }
                ],
            }
        ]
    }
    json_path = tmp_path / "foundation.json"
    json_path.write_text(json.dumps(payload), encoding="utf-8")

    count = import_usda_json_file(db_session, json_path, source="usda_foundation")
    assert count == 1

    # Re-import via zip to confirm idempotent upsert
    zip_path = tmp_path / "foundation.zip"
    with zipfile.ZipFile(zip_path, "w") as zf:
        zf.write(json_path, arcname="foundation.json")
    count_zip = import_usda_json_file(db_session, zip_path, source="usda_foundation")
    assert count_zip == 1

    total = db_session.scalar(select(func.count(Food.id)).where(Food.fdc_id == 8881001))
    assert total == 1

    food = db_session.scalar(select(Food).where(Food.fdc_id == 8881001))
    assert food is not None
    assert food.source == "usda_foundation"
    assert food.category == "Fruits and Fruit Juices"
    assert food.calories_kcal == 57.0
    assert food.protein_g == 0.74
    assert len(food.portions) == 1
    assert food.portions[0].gram_weight == 148.0
    assert food.portions[0].label == "1 cup"
    assert food.portions[0].is_default is True

    # Verify micronutrient unit conversion (0.0193 mg -> 19.3 ug)
    nutrients_by_key = get_nutrient_map_by_key(db_session)
    vit_k = db_session.scalar(
        select(FoodNutrient).where(
            FoodNutrient.food_id == food.id,
            FoodNutrient.nutrient_id == nutrients_by_key["vitamin_k"].id,
        )
    )
    assert vit_k is not None
    assert abs(vit_k.amount_per_basis - 19.3) < 0.01

    # Verify FTS sync
    from sqlalchemy import text

    fts_hit = db_session.execute(
        text("SELECT food_id FROM foods_fts WHERE foods_fts MATCH '\"Blueberry\"*'")
    ).all()
    assert any(int(r.food_id) == food.id for r in fts_hit)


def test_custom_food_crud_isolation_and_recent_logs(
    db_session: Session,
    auth_client,
) -> None:
    seed_starter_foods(db_session)
    client: TestClient = auth_client(email="alice@example.com", display_name="Alice")

    # Empty search falls back to starter foods
    fallback = client.get("/api/foods/search")
    assert fallback.status_code == 200
    assert len(fallback.json()) > 0

    # Create custom food with serving/package defaults & micronutrients
    create_res = client.post(
        "/api/foods",
        json={
            "name": "Alice Protein Bar",
            "brand": "Homemade",
            "source": "custom",
            "basis_unit": "serving",
            "basis_amount": 1,
            "serving_size_g": 60,
            "serving_description": "1 bar",
            "package_weight_g": 360,
            "servings_per_package": 6,
            "calories_kcal": 220,
            "protein_g": 20,
            "carbs_g": 22,
            "fat_g": 7,
            "micronutrients": {"calcium": 260, "iron": 3.6},
        },
    )
    assert create_res.status_code == 201, create_res.text
    created = create_res.json()
    food_id = created["id"]
    assert created["calories_kcal"] == 220
    assert len(created["portions"]) == 2
    micros = {m["key"]: m for m in created["micronutrients"]}
    assert micros["calcium"]["percent_dv"] == 20.0
    assert micros["iron"]["percent_dv"] == 20.0

    # Reject disallowed source on user creation
    bad_source = client.post(
        "/api/foods",
        json={
            "name": "Fake USDA",
            "source": "usda_foundation",
            "calories_kcal": 100,
            "protein_g": 1,
            "carbs_g": 1,
            "fat_g": 1,
        },
    )
    assert bad_source.status_code == 400

    # Log Alice's food and a starter food; empty search must return most recent first
    starter = client.get("/api/foods/search", params={"q": "banana"}).json()[0]
    alice = db_session.scalar(select(User).where(User.email == "alice@example.com"))
    assert alice is not None
    now = datetime.now(timezone.utc)
    db_session.add(
        FoodLog(
            user_id=alice.id,
            log_date=date.today(),
            meal_slot="breakfast",
            food_id=starter["id"],
            food_name_snapshot=starter["name"],
            quantity=1,
            unit_label="1 medium",
            resolved_grams=118,
            basis_factor=1.18,
            calories_kcal=105,
            protein_g=1.3,
            carbs_g=27,
            fat_g=0.4,
            created_at=now - timedelta(minutes=10),
        )
    )
    db_session.add(
        FoodLog(
            user_id=alice.id,
            log_date=date.today(),
            meal_slot="snack",
            food_id=food_id,
            food_name_snapshot="Alice Protein Bar",
            quantity=1,
            unit_label="1 bar",
            resolved_grams=60,
            basis_factor=1,
            calories_kcal=220,
            protein_g=20,
            carbs_g=22,
            fat_g=7,
            created_at=now,
        )
    )
    db_session.commit()

    recent = client.get("/api/foods/search").json()
    assert [r["id"] for r in recent[:2]] == [food_id, starter["id"]]

    # Update food
    update_res = client.put(
        f"/api/foods/{food_id}",
        json={"name": "Alice Super Protein Bar", "calories_kcal": 240},
    )
    assert update_res.status_code == 200
    assert update_res.json()["name"] == "Alice Super Protein Bar"
    assert update_res.json()["calories_kcal"] == 240

    # Register second (non-admin) user Bob and verify isolation
    bob_res = client.post(
        "/api/auth/register",
        json={
            "email": "bob@example.com",
            "display_name": "Bob",
            "password": "strongpassword123",
        },
    )
    assert bob_res.status_code == 201
    assert client.get(f"/api/foods/{food_id}").status_code == 404
    assert client.put(f"/api/foods/{food_id}", json={"name": "Hacked"}).status_code == 403
    assert client.delete(f"/api/foods/{food_id}").status_code == 403
    assert all(
        item["id"] != food_id
        for item in client.get("/api/foods/search", params={"q": "Alice"}).json()
    )

    # Login back as Alice and archive (DELETE)
    login_res = client.post(
        "/api/auth/login",
        json={"email": "alice@example.com", "password": "strongpassword123"},
    )
    assert login_res.status_code == 200
    del_res = client.delete(f"/api/foods/{food_id}")
    assert del_res.status_code == 204
    assert all(
        item["id"] != food_id
        for item in client.get("/api/foods/search", params={"q": "Alice"}).json()
    )


def test_admin_import_status_permissions(client: TestClient) -> None:
    _reset_import_status_for_tests()

    # First user becomes admin
    admin_reg = client.post(
        "/api/auth/register",
        json={
            "email": "admin@example.com",
            "display_name": "Admin",
            "password": "strongpassword123",
        },
    )
    assert admin_reg.status_code == 201
    assert admin_reg.json()["is_admin"] is True

    # Admin gets 200 on both status routes
    status_res = client.get("/api/admin/import-usda/status")
    assert status_res.status_code == 200
    body = status_res.json()
    assert body["state"] == "idle"
    assert body["imported_count"] == 0
    assert "total_usda_foods" in body

    alias_res = client.get("/api/admin/usda/status")
    assert alias_res.status_code == 200

    # Second user is non-admin and receives 403
    user_reg = client.post(
        "/api/auth/register",
        json={
            "email": "regular@example.com",
            "display_name": "Regular",
            "password": "strongpassword123",
        },
    )
    assert user_reg.status_code == 201
    assert user_reg.json()["is_admin"] is False

    assert client.get("/api/admin/import-usda/status").status_code == 403
    assert client.get("/api/admin/usda/status").status_code == 403
    assert client.post("/api/admin/import-usda").status_code == 403
    assert client.post("/api/admin/usda/import").status_code == 403


def test_import_usda_json_batched_progress_and_upsert(
    db_session: Session, tmp_path: Path
) -> None:
    def _make_record(fdc_id: int, name: str, kcal: float, portion_g: float, vit_c: float) -> dict:
        return {
            "fdcId": fdc_id,
            "description": name,
            "foodCategory": {"description": "Test Category"},
            "foodNutrients": [
                {"nutrient": {"id": 1008, "unitName": "kcal"}, "amount": kcal},
                {"nutrient": {"id": 1003, "unitName": "g"}, "amount": 5.0},
                {"nutrient": {"id": 1162, "unitName": "mg"}, "amount": vit_c},
            ],
            "foodPortions": [
                {"portionDescription": "1 serving", "gramWeight": portion_g},
                {"portionDescription": "1 cup", "gramWeight": portion_g * 2},
            ],
        }

    records = [
        _make_record(9900101 + i, f"BatchAlpha Food {i}", 100.0 + i, 50.0, 10.0 + i)
        for i in range(5)
    ]
    json_path = tmp_path / "batch_foundation.json"
    json_path.write_text(json.dumps({"FoundationFoods": records}), encoding="utf-8")

    progress_events: list[tuple[int, int | None]] = []
    count = import_usda_json_file(
        db_session,
        json_path,
        source="usda_foundation",
        batch_size=2,
        progress_callback=lambda done, total: progress_events.append((done, total)),
    )
    assert count == 5
    assert progress_events == [(2, None), (4, None), (5, None)]

    food_ids = list(
        db_session.scalars(
            select(Food.id).where(Food.fdc_id.between(9900101, 9900105))
        ).all()
    )
    assert len(food_ids) == 5
    assert (
        db_session.scalar(
            select(func.count(FoodPortion.id)).where(FoodPortion.food_id.in_(food_ids))
        )
        == 10
    )
    assert (
        db_session.scalar(
            select(func.count(FoodNutrient.food_id)).where(FoodNutrient.food_id.in_(food_ids))
        )
        == 5
    )

    # Re-import with updated names, macros, and only 1 portion per food
    updated_records = [
        {
            "fdcId": 9900101 + i,
            "description": f"BatchBeta Food {i}",
            "foodCategory": {"description": "Updated Category"},
            "foodNutrients": [
                {"nutrient": {"id": 1008, "unitName": "kcal"}, "amount": 200.0 + i},
                {"nutrient": {"id": 1162, "unitName": "mg"}, "amount": 25.0},
                {"nutrient": {"id": 1087, "unitName": "mg"}, "amount": 80.0},
            ],
            "foodPortions": [
                {"portionDescription": "1 bowl", "gramWeight": 120.0},
            ],
        }
        for i in range(5)
    ]
    json_path.write_text(json.dumps({"FoundationFoods": updated_records}), encoding="utf-8")

    progress_events_2: list[tuple[int, int | None]] = []
    count_2 = import_usda_json_file(
        db_session,
        json_path,
        source="usda_foundation",
        batch_size=2,
        progress_callback=lambda done, total: progress_events_2.append((done, total)),
    )
    assert count_2 == 5
    assert progress_events_2 == [(2, None), (4, None), (5, None)]

    assert (
        db_session.scalar(
            select(func.count(Food.id)).where(Food.fdc_id.between(9900101, 9900105))
        )
        == 5
    )
    assert (
        db_session.scalar(
            select(func.count(FoodPortion.id)).where(FoodPortion.food_id.in_(food_ids))
        )
        == 5
    )
    assert (
        db_session.scalar(
            select(func.count(FoodNutrient.food_id)).where(FoodNutrient.food_id.in_(food_ids))
        )
        == 10
    )

    sample = db_session.scalar(select(Food).where(Food.fdc_id == 9900101))
    assert sample is not None
    assert sample.name == "BatchBeta Food 0"
    assert sample.calories_kcal == 200.0
    assert sample.portions[0].label == "1 bowl"

    old_hits = db_session.execute(
        text("SELECT food_id FROM foods_fts WHERE foods_fts MATCH '\"BatchAlpha\"*'")
    ).all()
    new_hits = db_session.execute(
        text("SELECT food_id FROM foods_fts WHERE foods_fts MATCH '\"BatchBeta\"*'")
    ).all()
    assert len(old_hits) == 0
    assert len(new_hits) == 5


class _FakePopen:
    def __init__(self, stdout_lines: list[str], stderr_lines: list[str], returncode: int) -> None:
        self.stdout = io.StringIO("".join(f"{line}\n" for line in stdout_lines))
        self.stderr = io.StringIO("".join(f"{line}\n" for line in stderr_lines))
        self._returncode = returncode

    def wait(self) -> int:
        return self._returncode


def _wait_for_terminal_state(db_session: Session, timeout: float = 3.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        current = get_import_status(db_session)
        if current.state in ("completed", "error"):
            return current
        time.sleep(0.02)
    return get_import_status(db_session)


def test_start_background_usda_import_subprocess_success(
    db_session: Session, monkeypatch
) -> None:
    _reset_import_status_for_tests()
    captured: dict[str, object] = {}

    def _fake_popen(cmd, **kwargs):
        captured["cmd"] = cmd
        captured["env"] = kwargs.get("env")
        return _FakePopen(
            stdout_lines=[
                json.dumps({"state": "running", "message": "Downloading...", "imported_count": 0}),
                json.dumps(
                    {
                        "state": "running",
                        "message": "Importing usda_foundation (20/42)...",
                        "imported_count": 20,
                    }
                ),
                json.dumps(
                    {
                        "state": "completed",
                        "message": "Imported 42 USDA foods.",
                        "imported_count": 42,
                    }
                ),
            ],
            stderr_lines=[],
            returncode=0,
        )

    monkeypatch.setattr(usda_import.subprocess, "Popen", _fake_popen)

    initial, started = start_background_usda_import(db_session, lambda: db_session)
    assert started is True
    assert initial.state in ("running", "completed")

    cmd = captured["cmd"]
    assert cmd == [
        usda_import.sys.executable,
        "-m",
        "app.cli",
        "import-usda",
        "--progress-json",
    ]
    assert captured["env"]["DATABASE_PATH"] == usda_import.settings.DATABASE_PATH

    final = _wait_for_terminal_state(db_session)
    assert final.state == "completed"
    assert final.imported_count == 42
    assert final.message == "Imported 42 USDA foods."
    assert final.finished_at is not None


def test_start_background_usda_import_subprocess_error_from_stderr(
    db_session: Session, monkeypatch
) -> None:
    _reset_import_status_for_tests()

    def _fake_popen(_cmd, **_kwargs):
        return _FakePopen(
            stdout_lines=[
                json.dumps({"state": "running", "message": "Downloading...", "imported_count": 0}),
            ],
            stderr_lines=["ConnectionError: USDA server unreachable"],
            returncode=1,
        )

    monkeypatch.setattr(usda_import.subprocess, "Popen", _fake_popen)

    _initial, started = start_background_usda_import(db_session, lambda: db_session)
    assert started is True

    final = _wait_for_terminal_state(db_session)
    assert final.state == "error"
    assert "USDA server unreachable" in (final.message or "")
    assert final.finished_at is not None


def test_start_background_usda_import_subprocess_error_from_json(
    db_session: Session, monkeypatch
) -> None:
    _reset_import_status_for_tests()

    def _fake_popen(_cmd, **_kwargs):
        return _FakePopen(
            stdout_lines=[
                json.dumps(
                    {
                        "state": "error",
                        "message": "USDA import failed: corrupt zip",
                        "imported_count": 10,
                    }
                ),
            ],
            stderr_lines=["Traceback..."],
            returncode=1,
        )

    monkeypatch.setattr(usda_import.subprocess, "Popen", _fake_popen)

    _initial, started = start_background_usda_import(db_session, lambda: db_session)
    assert started is True

    final = _wait_for_terminal_state(db_session)
    assert final.state == "error"
    assert final.imported_count == 10
    assert final.message == "USDA import failed: corrupt zip"
    assert final.finished_at is not None


def test_streaming_usda_parser_tiny_chunks_and_structures(
    db_session: Session, tmp_path: Path
) -> None:
    # 1. FoundationFoods with multibyte unicode and extra preceding keys (including number + object)
    foundation_text = (
        '\ufeff{"version": 123456789, "meta": {"generated": "2026-01-01", "items": [1, 2, 3]}, '
        '"FoundationFoods": ['
        '{"fdcId": 9910001, "description": "Crème Brûlée — µg Test", '
        '"foodNutrients": [{"nutrient": {"id": 1008, "unitName": "kcal"}, "amount": 250}]}, '
        '{"fdcId": 9910002, "description": "Jalapeño Pepper", '
        '"foodNutrients": [{"nutrient": {"id": 1008, "unitName": "kcal"}, "amount": 29}]}'
        ']}'
    )
    key, it = usda_import._iter_usda_records_from_stream(
        io.StringIO(foundation_text), chunk_size=17
    )
    assert key == "FoundationFoods"
    items = list(it)
    assert len(items) == 2
    assert items[0]["description"] == "Crème Brûlée — µg Test"
    assert items[1]["description"] == "Jalapeño Pepper"

    # 2. SRLegacyFoods
    sr_text = json.dumps(
        {
            "SRLegacyFoods": [
                {
                    "fdcId": 9910003,
                    "description": "Legacy Oat Bran",
                    "foodNutrients": [
                        {"nutrient": {"id": 1008, "unitName": "kcal"}, "amount": 246}
                    ],
                }
            ]
        }
    )
    sr_key, sr_it = usda_import._iter_usda_records_from_stream(
        io.StringIO(sr_text), chunk_size=17
    )
    assert sr_key == "SRLegacyFoods"
    assert [r["fdcId"] for r in sr_it] == [9910003]

    # 3. Bare JSON array
    bare_text = json.dumps(
        [
            {
                "fdcId": 9910004,
                "description": "Bare Array Food",
                "foodNutrients": [
                    {"nutrient": {"id": 1008, "unitName": "kcal"}, "amount": 90}
                ],
            }
        ]
    )
    bare_key, bare_it = usda_import._iter_usda_records_from_stream(
        io.StringIO(bare_text), chunk_size=17
    )
    assert bare_key is None
    assert [r["fdcId"] for r in bare_it] == [9910004]

    # 4. Full streaming import via import_usda_json_file with chunk_size=17 (JSON + ZIP)
    json_path = tmp_path / "unicode_foundation.json"
    json_path.write_text(foundation_text, encoding="utf-8")
    imported = import_usda_json_file(
        db_session,
        json_path,
        source="usda_foundation",
        batch_size=1,
        chunk_size=17,
    )
    assert imported == 2
    creme = db_session.scalar(select(Food).where(Food.fdc_id == 9910001))
    assert creme is not None
    assert creme.name == "Crème Brûlée — µg Test"

    zip_path = tmp_path / "sr_legacy.zip"
    with zipfile.ZipFile(zip_path, "w") as zf:
        zf.writestr("sr_legacy.json", sr_text.encode("utf-8"))
    zip_imported = import_usda_json_file(
        db_session,
        zip_path,
        source="usda_sr_legacy",
        chunk_size=17,
    )
    assert zip_imported == 1

    # 5. Unsupported structures raise ValueError
    for bad in ("", "{}", '{"OtherKey": []}', "123", '{"FoundationFoods": "oops"}'):
        with pytest.raises(ValueError):
            usda_import._iter_usda_records_from_stream(io.StringIO(bad), chunk_size=17)


def test_food_search_aliases_relaxed_or_ranking_source_group_and_offset(
    db_session: Session,
    auth_client,
) -> None:
    from app.database import sync_food_fts

    client: TestClient = auth_client(email="chef@example.com", display_name="Chef")

    usda_foods = [
        Food(
            owner_user_id=None,
            source="usda_sr_legacy",
            name='Beef, rib, whole (ribs 6-12), separable lean and fat, trimmed to 1/4" fat, prime, cooked, roasted',
            category="Beef Products",
            fdc_id=9920001,
            basis_unit="g",
            basis_amount=100.0,
            calories_kcal=360,
            protein_g=21,
            carbs_g=0,
            fat_g=30,
        ),
        Food(
            owner_user_id=None,
            source="usda_sr_legacy",
            name="Beef, rib, large end (ribs 6-9), roast, choice, cooked",
            category="Beef Products",
            fdc_id=9920002,
            basis_unit="g",
            basis_amount=100.0,
            calories_kcal=320,
            protein_g=22,
            carbs_g=0,
            fat_g=25,
        ),
        Food(
            owner_user_id=None,
            source="usda_foundation",
            name="Beef, ribeye steak, boneless, cooked",
            category="Beef Products",
            fdc_id=9920003,
            basis_unit="g",
            basis_amount=100.0,
            calories_kcal=291,
            protein_g=24,
            carbs_g=0,
            fat_g=21,
        ),
        Food(
            owner_user_id=None,
            source="usda_sr_legacy",
            name="Peppers, sweet, red, raw",
            category="Vegetables",
            fdc_id=9920004,
            basis_unit="g",
            basis_amount=100.0,
            calories_kcal=31,
            protein_g=1,
            carbs_g=6,
            fat_g=0.3,
        ),
        Food(
            owner_user_id=None,
            source="open_food_facts",
            name="Prime Rib Jerky",
            brand="TrailCo",
            category="Snacks",
            barcode="001122334455",
            basis_unit="g",
            basis_amount=100.0,
            calories_kcal=300,
            protein_g=40,
            carbs_g=10,
            fat_g=8,
        ),
    ]
    for f in usda_foods:
        db_session.add(f)
    db_session.commit()
    for f in usda_foods:
        sync_food_fts(db_session, f)
    db_session.commit()

    # Culinary alias: "prime rib" and plural "prime ribs" both match USDA rib roast entries
    for query in ("prime rib", "prime ribs"):
        res = client.get("/api/foods/search", params={"q": query})
        assert res.status_code == 200
        names = [item["name"] for item in res.json()]
        assert any("whole (ribs 6-12)" in n for n in names)
        assert any("large end (ribs 6-9), roast" in n for n in names)

    # Alias: "bell pepper" finds "Peppers, sweet, red, raw"
    bp_res = client.get("/api/foods/search", params={"q": "bell pepper"})
    assert bp_res.status_code == 200
    assert any("Peppers, sweet" in item["name"] for item in bp_res.json())

    # Alias: "rib eye" finds "ribeye"
    re_res = client.get("/api/foods/search", params={"q": "rib eye"})
    assert re_res.status_code == 200
    assert any("ribeye" in item["name"].lower() for item in re_res.json())

    # Exact custom food "Prime Rib" ranks above partial USDA matches (match_tier > source_rank)
    custom_res = client.post(
        "/api/foods",
        json={
            "name": "Prime Rib",
            "source": "custom",
            "calories_kcal": 350,
            "protein_g": 23,
            "carbs_g": 0,
            "fat_g": 28,
        },
    )
    assert custom_res.status_code == 201
    custom_id = custom_res.json()["id"]

    ranked = client.get("/api/foods/search", params={"q": "prime rib"}).json()
    assert ranked[0]["id"] == custom_id
    assert ranked[0]["name"] == "Prime Rib"

    # Also add a gemini_label food (appears in both "mine" and "packaged")
    label_res = client.post(
        "/api/foods",
        json={
            "name": "Prime Rib Seasoning Mix",
            "source": "gemini_label",
            "calories_kcal": 200,
            "protein_g": 5,
            "carbs_g": 40,
            "fat_g": 2,
        },
    )
    assert label_res.status_code == 201

    # Relaxed OR fallback: one token misses ("nonexistentword"), closest matches still return
    fallback_res = client.get(
        "/api/foods/search", params={"q": "beef rib nonexistentword"}
    )
    assert fallback_res.status_code == 200
    fallback_items = fallback_res.json()
    assert len(fallback_items) >= 3
    assert "beef" in fallback_items[0]["name"].lower()
    assert "rib" in fallback_items[0]["name"].lower()

    # source_group filtering on FTS search
    mine_items = client.get(
        "/api/foods/search", params={"q": "prime rib", "source_group": "mine"}
    ).json()
    assert {i["source"] for i in mine_items} == {"custom", "gemini_label"}

    usda_items = client.get(
        "/api/foods/search", params={"q": "prime rib", "source_group": "usda"}
    ).json()
    assert len(usda_items) >= 2
    assert all(i["source"] in ("usda_foundation", "usda_sr_legacy") for i in usda_items)

    packaged_items = client.get(
        "/api/foods/search", params={"q": "prime rib", "source_group": "packaged"}
    ).json()
    assert {i["source"] for i in packaged_items} == {"open_food_facts", "gemini_label"}

    # source_group filtering on empty query
    empty_mine = client.get("/api/foods/search", params={"source_group": "mine"}).json()
    assert len(empty_mine) == 2
    assert all(i["source"] in ("custom", "gemini_label") for i in empty_mine)

    # offset pagination
    page_1 = client.get(
        "/api/foods/search", params={"q": "prime rib", "limit": 2, "offset": 0}
    ).json()
    page_2 = client.get(
        "/api/foods/search", params={"q": "prime rib", "limit": 2, "offset": 2}
    ).json()
    assert len(page_1) == 2
    assert len(page_2) >= 2
    assert {i["id"] for i in page_1}.isdisjoint({i["id"] for i in page_2})


def test_shared_foods_visibility_owner_name_permissions_and_label_portion_refresh(
    db_session: Session,
    auth_client,
) -> None:
    client: TestClient = auth_client(email="alice@example.com", display_name="Alice")
    alice_food_res = client.post(
        "/api/foods",
        json={
            "name": "Alice Granola Crunch",
            "brand": "Homemade",
            "source": "custom",
            "basis_unit": "serving",
            "basis_amount": 1,
            "serving_size_g": 45,
            "serving_description": "1/2 cup",
            "package_weight_g": 450,
            "servings_per_package": 10,
            "calories_kcal": 190,
            "protein_g": 6,
            "carbs_g": 26,
            "fat_g": 7,
        },
    )
    assert alice_food_res.status_code == 201
    alice_food_id = alice_food_res.json()["id"]
    assert alice_food_res.json()["owner_name"] is None

    # Update owned food with Gemini label fields and verify default serving/package portions refresh
    bad_source_update = client.put(
        f"/api/foods/{alice_food_id}",
        json={"source": "usda_foundation"},
    )
    assert bad_source_update.status_code == 400

    label_update = client.put(
        f"/api/foods/{alice_food_id}",
        json={
            "source": "gemini_label",
            "serving_size_g": 55,
            "serving_description": "2/3 cup",
            "package_weight_g": 550,
            "servings_per_package": 10,
            "calories_kcal": 220,
        },
    )
    assert label_update.status_code == 200
    updated_detail = label_update.json()
    assert updated_detail["source"] == "gemini_label"
    assert updated_detail["serving_size_g"] == 55
    default_portion = next(p for p in updated_detail["portions"] if p["is_default"])
    assert default_portion["label"] == "2/3 cup"
    assert default_portion["gram_weight"] == 55
    pkg_portion = next(
        p for p in updated_detail["portions"] if "package" in p["label"].lower()
    )
    assert pkg_portion["gram_weight"] == 550
    assert pkg_portion["serving_multiplier"] == 10

    # Register Bob (no sharing yet)
    bob_reg = client.post(
        "/api/auth/register",
        json={
            "email": "bob@example.com",
            "display_name": "Bob",
            "password": "strongpassword123",
        },
    )
    assert bob_reg.status_code == 201

    assert client.get("/api/foods/search", params={"source_group": "shared"}).json() == []
    assert client.get(f"/api/foods/{alice_food_id}").status_code == 404
    assert (
        client.get("/api/foods/search", params={"q": "Granola"}).json() == []
    )

    # Alice enables sharing with Bob
    bob_id = bob_reg.json()["id"]
    client.post(
        "/api/auth/login",
        json={"email": "alice@example.com", "password": "strongpassword123"},
    )
    share_res = client.put(f"/api/sharing/{bob_id}", json={"enabled": True})
    assert share_res.status_code == 200

    # Log back in as Bob: Alice's food is now visible with owner_name == "Alice"
    client.post(
        "/api/auth/login",
        json={"email": "bob@example.com", "password": "strongpassword123"},
    )
    shared_list = client.get("/api/foods/search", params={"source_group": "shared"}).json()
    assert len(shared_list) == 1
    assert shared_list[0]["id"] == alice_food_id
    assert shared_list[0]["owner_name"] == "Alice"

    search_hit = client.get("/api/foods/search", params={"q": "Granola"}).json()
    assert len(search_hit) == 1
    assert search_hit[0]["owner_name"] == "Alice"

    detail_hit = client.get(f"/api/foods/{alice_food_id}")
    assert detail_hit.status_code == 200
    assert detail_hit.json()["owner_name"] == "Alice"

    # Bob still cannot edit or delete Alice's shared food
    assert client.put(f"/api/foods/{alice_food_id}", json={"name": "Hijacked"}).status_code == 403
    assert client.delete(f"/api/foods/{alice_food_id}").status_code == 403

    # Alice disables sharing -> hidden from Bob again
    client.post(
        "/api/auth/login",
        json={"email": "alice@example.com", "password": "strongpassword123"},
    )
    assert client.put(f"/api/sharing/{bob_id}", json={"enabled": False}).status_code == 200

    client.post(
        "/api/auth/login",
        json={"email": "bob@example.com", "password": "strongpassword123"},
    )
    assert client.get("/api/foods/search", params={"source_group": "shared"}).json() == []
    assert client.get(f"/api/foods/{alice_food_id}").status_code == 404


def test_food_image_url_in_search_detail_create_and_update(
    auth_client,
) -> None:
    client: TestClient = auth_client(email="photouser@example.com", display_name="Photo")

    create_res = client.post(
        "/api/foods",
        json={
            "name": "Photo Berry Bowl",
            "source": "custom",
            "calories_kcal": 180,
            "protein_g": 8,
            "carbs_g": 28,
            "fat_g": 4,
        },
    )
    assert create_res.status_code == 201
    food_id = create_res.json()["id"]
    assert create_res.json()["image_url"] is None

    # Minimal valid 1x1 PNG
    png_bytes = (
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
        b"\x08\x06\x00\x00\x00\x1f\x15c4\x00\x00\x00\rIDATx\x9cc`\x00\x00\x00"
        b"\x02\x00\x01H\xaf\xa4q\x00\x00\x00\x00IEND\xaeB`\x82"
    )
    upload_res = client.post(
        f"/api/foods/{food_id}/image",
        files={"image": ("bowl.png", png_bytes, "image/png")},
    )
    assert upload_res.status_code == 200, upload_res.text
    expected_url = upload_res.json()["image_url"]
    assert expected_url and expected_url.startswith("/api/images/")

    detail_res = client.get(f"/api/foods/{food_id}")
    assert detail_res.status_code == 200
    assert detail_res.json()["image_url"] == expected_url

    search_res = client.get("/api/foods/search", params={"q": "Photo Berry Bowl"})
    assert search_res.status_code == 200
    assert len(search_res.json()) == 1
    assert search_res.json()[0]["image_url"] == expected_url

    update_res = client.put(f"/api/foods/{food_id}", json={"calories_kcal": 195})
    assert update_res.status_code == 200
    assert update_res.json()["image_url"] == expected_url


def test_fts5_explicit_and_on_plural_multiword_queries_and_aliases(
    db_session: Session,
    auth_client,
) -> None:
    from app.routers.foods import _CULINARY_ALIASES, sanitize_fts_query

    assert (
        sanitize_fts_query("egg whites liquid")
        == '"egg"* AND ("whites"* OR "white"*) AND "liquid"*'
    )

    seed_starter_foods(db_session)
    client: TestClient = auth_client(email="ftsplural@example.com", display_name="FTS")

    for query in (
        "egg whites liquid",
        "chicken breasts raw",
        "baked sweet potatoes",
        "almonds berries",
    ):
        res = client.get("/api/foods/search", params={"q": query})
        assert res.status_code == 200, f"Query failed for {query!r}: {res.text}"
        assert isinstance(res.json(), list)

    for alias_key in _CULINARY_ALIASES:
        res = client.get("/api/foods/search", params={"q": alias_key})
        assert res.status_code == 200, f"Alias failed for {alias_key!r}: {res.text}"
        assert isinstance(res.json(), list)


def test_portion_ids_preserved_on_usda_reimport_and_food_update(
    db_session: Session,
    auth_client,
    tmp_path: Path,
) -> None:
    # 1. USDA re-import preserves FoodPortion.id by label and gram-weight fallback
    initial_payload = {
        "FoundationFoods": [
            {
                "fdcId": 9950001,
                "description": "Portion Preserve Eggs",
                "foodCategory": {"description": "Eggs"},
                "foodNutrients": [
                    {"nutrient": {"id": 1008, "unitName": "kcal"}, "amount": 143.0},
                ],
                "foodPortions": [
                    {"portionDescription": "1 large", "gramWeight": 50.0},
                    {"portionDescription": "1 jumbo egg", "gramWeight": 63.0},
                    {"portionDescription": "obsolete scoop", "gramWeight": 99.0},
                ],
            }
        ]
    }
    json_path = tmp_path / "portions.json"
    json_path.write_text(json.dumps(initial_payload), encoding="utf-8")
    assert import_usda_json_file(db_session, json_path, source="usda_foundation") == 1

    food = db_session.scalar(select(Food).where(Food.fdc_id == 9950001))
    assert food is not None
    orig_ids = {p.label: p.id for p in food.portions}
    assert set(orig_ids) == {"1 large", "1 jumbo egg", "obsolete scoop"}

    reimport_payload = {
        "FoundationFoods": [
            {
                "fdcId": 9950001,
                "description": "Portion Preserve Eggs",
                "foodCategory": {"description": "Eggs"},
                "foodNutrients": [
                    {"nutrient": {"id": 1008, "unitName": "kcal"}, "amount": 145.0},
                ],
                "foodPortions": [
                    # Matches "1 large" by normalized label (even with changed gram weight)
                    {"portionDescription": "1 Large", "gramWeight": 51.0},
                    # Matches "1 jumbo egg" by gram weight within 0.5g
                    {"portionDescription": "1 jumbo", "gramWeight": 63.2},
                    # Brand new portion
                    {"portionDescription": "1 cup liquid", "gramWeight": 243.0},
                ],
            }
        ]
    }
    json_path.write_text(json.dumps(reimport_payload), encoding="utf-8")
    assert import_usda_json_file(db_session, json_path, source="usda_foundation") == 1

    db_session.expire_all()
    food_after = db_session.scalar(select(Food).where(Food.fdc_id == 9950001))
    assert food_after is not None
    new_portions = {p.label: p for p in food_after.portions}
    assert set(new_portions) == {"1 Large", "1 jumbo", "1 cup liquid"}
    assert "obsolete scoop" not in new_portions
    assert new_portions["1 Large"].id == orig_ids["1 large"]
    assert new_portions["1 Large"].gram_weight == 51.0
    assert new_portions["1 Large"].is_default is True
    assert new_portions["1 jumbo"].id == orig_ids["1 jumbo egg"]
    assert new_portions["1 jumbo"].gram_weight == 63.2
    assert new_portions["1 jumbo"].is_default is False
    # SQLite may reuse the max deleted rowid when inserting; verify it didn't overwrite a preserved portion.
    assert new_portions["1 cup liquid"].id not in {
        orig_ids["1 large"],
        orig_ids["1 jumbo egg"],
    }

    # 2. PUT /api/foods/{id} preserves default & package FoodPortion.id in place
    client: TestClient = auth_client(email="portionkeep@example.com", display_name="Keeper")
    create_res = client.post(
        "/api/foods",
        json={
            "name": "Keeper Protein Oats",
            "source": "custom",
            "basis_unit": "serving",
            "basis_amount": 1,
            "serving_size_g": 40,
            "serving_description": "1/2 cup",
            "package_weight_g": 400,
            "servings_per_package": 10,
            "calories_kcal": 150,
            "protein_g": 10,
            "carbs_g": 24,
            "fat_g": 3,
        },
    )
    assert create_res.status_code == 201
    created = create_res.json()
    food_id = created["id"]
    orig_default_id = next(p["id"] for p in created["portions"] if p["is_default"])
    orig_pkg_id = next(
        p["id"] for p in created["portions"] if "package" in p["label"].lower()
    )

    update_res = client.put(
        f"/api/foods/{food_id}",
        json={
            "serving_size_g": 50,
            "serving_description": "2/3 cup",
            "package_weight_g": 500,
            "servings_per_package": 10,
        },
    )
    assert update_res.status_code == 200
    updated_portions = update_res.json()["portions"]
    updated_default = next(p for p in updated_portions if p["is_default"])
    updated_pkg = next(
        p for p in updated_portions if "package" in p["label"].lower()
    )
    assert updated_default["id"] == orig_default_id
    assert updated_default["label"] == "2/3 cup"
    assert updated_default["gram_weight"] == 50
    assert updated_pkg["id"] == orig_pkg_id
    assert updated_pkg["gram_weight"] == 500

    # Clearing package_weight_g removes only package portion; default ID stays intact
    clear_pkg_res = client.put(
        f"/api/foods/{food_id}",
        json={"package_weight_g": None},
    )
    assert clear_pkg_res.status_code == 200
    remaining = clear_pkg_res.json()["portions"]
    assert len(remaining) == 1
    assert remaining[0]["id"] == orig_default_id


def test_food_library_scopes_shared_search_sort_and_excludes_usda_recipes(
    db_session: Session,
    auth_client,
) -> None:
    # Seed starter USDA foods (must NEVER appear in library)
    seed_starter_foods(db_session)

    # Insert a global Open Food Facts scan
    off_food = Food(
        owner_user_id=None,
        source="open_food_facts",
        name="Sparkling Lime Water",
        brand="BubblyCo",
        category="Beverages",
        barcode="012345678905",
        basis_unit="serving",
        basis_amount=1,
        calories_kcal=0,
        protein_g=0,
        carbs_g=0,
        fat_g=0,
        created_at=datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc),
        updated_at=datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc),
    )
    db_session.add(off_food)
    db_session.commit()

    # Register Alice (User A)
    client: TestClient = auth_client(email="alice_lib@example.com", display_name="Alice")
    alice = db_session.scalar(select(User).where(User.email == "alice_lib@example.com"))
    assert alice is not None

    # Create Alice's custom, gemini_label, archived, and recipe foods
    a_custom = client.post(
        "/api/foods",
        json={
            "name": "Zebra Almond Butter",
            "brand": "AliceKitchen",
            "category": "Spreads",
            "source": "custom",
            "calories_kcal": 190,
            "protein_g": 7,
            "carbs_g": 6,
            "fat_g": 17,
        },
    ).json()
    a_label = client.post(
        "/api/foods",
        json={
            "name": "Alpha Keto Bar",
            "brand": "CrunchLab",
            "barcode": "099887766554",
            "source": "gemini_label",
            "calories_kcal": 200,
            "protein_g": 15,
            "carbs_g": 20,
            "fat_g": 9,
        },
    ).json()
    a_archived = client.post(
        "/api/foods",
        json={
            "name": "Archived Ghost Food",
            "source": "custom",
            "calories_kcal": 50,
            "protein_g": 1,
            "carbs_g": 5,
            "fat_g": 1,
        },
    ).json()
    assert client.delete(f"/api/foods/{a_archived['id']}").status_code == 204

    a_recipe = Food(
        owner_user_id=alice.id,
        source="recipe",
        name="Alice Secret Chili",
        basis_unit="serving",
        basis_amount=1,
        calories_kcal=350,
        protein_g=28,
        carbs_g=30,
        fat_g=10,
    )
    db_session.add(a_recipe)
    db_session.commit()

    # Set deterministic timestamps for sort testing
    db_session.get(Food, a_custom["id"]).created_at = datetime(2026, 12, 2, 10, 0, tzinfo=timezone.utc)
    db_session.get(Food, a_custom["id"]).updated_at = datetime(2026, 12, 5, 10, 0, tzinfo=timezone.utc)
    db_session.get(Food, a_label["id"]).created_at = datetime(2026, 12, 4, 10, 0, tzinfo=timezone.utc)
    db_session.get(Food, a_label["id"]).updated_at = datetime(2026, 12, 4, 10, 0, tzinfo=timezone.utc)
    db_session.commit()

    # Register Bob (User B) and Charlie (User C)
    bob_id = client.post(
        "/api/auth/register",
        json={"email": "bob_lib@example.com", "display_name": "Bob", "password": "strongpassword123"},
    ).json()["id"]
    client.post(
        "/api/auth/register",
        json={"email": "charlie_lib@example.com", "display_name": "Charlie", "password": "strongpassword123"},
    )

    # Alice shares ONLY with Bob
    client.post(
        "/api/auth/login",
        json={"email": "alice_lib@example.com", "password": "strongpassword123"},
    )
    assert client.put(f"/api/sharing/{bob_id}", json={"enabled": True}).status_code == 200

    # --- As Alice ---
    lib_all = client.get("/api/foods/library", params={"scope": "all"}).json()
    assert lib_all["counts"] == {"all": 3, "mine": 2, "shared": 0, "scanned": 2}
    assert lib_all["total"] == 3
    all_names = [i["name"] for i in lib_all["items"]]
    assert all_names == ["Zebra Almond Butter", "Alpha Keto Bar", "Sparkling Lime Water"]
    assert all(i["source"] in ("custom", "gemini_label", "open_food_facts") for i in lib_all["items"])
    assert all(i["created_at"] is not None and i["updated_at"] is not None for i in lib_all["items"])

    # Sort tests on Alice's "mine"
    mine_created = client.get("/api/foods/library", params={"scope": "mine", "sort": "created"}).json()
    assert [i["name"] for i in mine_created["items"]] == ["Alpha Keto Bar", "Zebra Almond Butter"]
    mine_name = client.get("/api/foods/library", params={"scope": "mine", "sort": "name"}).json()
    assert [i["name"] for i in mine_name["items"]] == ["Alpha Keto Bar", "Zebra Almond Butter"]
    mine_updated = client.get("/api/foods/library", params={"scope": "mine", "sort": "updated"}).json()
    assert [i["name"] for i in mine_updated["items"]] == ["Zebra Almond Butter", "Alpha Keto Bar"]

    # Search by name, brand, and barcode (counts stay unfiltered by q)
    q_name = client.get("/api/foods/library", params={"q": "zebra"}).json()
    assert q_name["total"] == 1
    assert q_name["items"][0]["name"] == "Zebra Almond Butter"
    assert q_name["counts"] == {"all": 3, "mine": 2, "shared": 0, "scanned": 2}

    q_brand = client.get("/api/foods/library", params={"q": "bubbly"}).json()
    assert [i["name"] for i in q_brand["items"]] == ["Sparkling Lime Water"]

    q_barcode = client.get("/api/foods/library", params={"q": "099887766554"}).json()
    assert [i["name"] for i in q_barcode["items"]] == ["Alpha Keto Bar"]

    # Pagination
    pg1 = client.get("/api/foods/library", params={"sort": "name", "limit": 2, "offset": 0}).json()
    pg2 = client.get("/api/foods/library", params={"sort": "name", "limit": 2, "offset": 2}).json()
    assert pg1["total"] == 3 and len(pg1["items"]) == 2
    assert pg2["total"] == 3 and len(pg2["items"]) == 1
    assert {i["id"] for i in pg1["items"]}.isdisjoint({i["id"] for i in pg2["items"]})

    # --- As Bob (shared viewer) ---
    client.post(
        "/api/auth/login",
        json={"email": "bob_lib@example.com", "password": "strongpassword123"},
    )
    bob_all = client.get("/api/foods/library", params={"scope": "all"}).json()
    assert bob_all["counts"] == {"all": 3, "mine": 0, "shared": 2, "scanned": 2}
    bob_shared = client.get("/api/foods/library", params={"scope": "shared"}).json()
    assert len(bob_shared["items"]) == 2
    assert all(i["owner_name"] == "Alice" for i in bob_shared["items"])
    bob_scanned = client.get("/api/foods/library", params={"scope": "scanned"}).json()
    assert {i["name"] for i in bob_scanned["items"]} == {"Sparkling Lime Water", "Alpha Keto Bar"}

    # --- As Charlie (NOT shared) ---
    client.post(
        "/api/auth/login",
        json={"email": "charlie_lib@example.com", "password": "strongpassword123"},
    )
    charlie_all = client.get("/api/foods/library", params={"scope": "all"}).json()
    assert charlie_all["counts"] == {"all": 1, "mine": 0, "shared": 0, "scanned": 1}
    assert [i["name"] for i in charlie_all["items"]] == ["Sparkling Lime Water"]
    assert client.get("/api/foods/library", params={"scope": "shared"}).json()["items"] == []
