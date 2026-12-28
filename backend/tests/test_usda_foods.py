from __future__ import annotations

import json
import zipfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.food import Food, FoodNutrient, Nutrient
from app.models.log import FoodLog
from app.models.user import User
from app.services.nutrients import (
    compute_percent_dv,
    dv_to_amount,
    get_nutrient_map_by_key,
    get_nutrient_map_by_usda_id,
    seed_canonical_nutrients,
)
from app.services.usda_import import (
    _reset_import_status_for_tests,
    import_usda_json_file,
    seed_starter_foods,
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
