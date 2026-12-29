from __future__ import annotations

from datetime import date, timedelta

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.models.food import Food, FoodNutrient, FoodPortion, Nutrient
from app.models.log import FoodLog
from app.services.recipes import LB_TO_G, OZ_TO_G, resolve_food_unit


def _seed_nutrients(db: Session) -> dict[str, Nutrient]:
    items = [
        Nutrient(
            key="calcium",
            name="Calcium",
            unit="mg",
            category="mineral",
            usda_nutrient_id=1087,
            fda_daily_value=1300.0,
        ),
        Nutrient(
            key="iron",
            name="Iron",
            unit="mg",
            category="mineral",
            usda_nutrient_id=1089,
            fda_daily_value=18.0,
        ),
        Nutrient(
            key="vitamin_d",
            name="Vitamin D",
            unit="ug",
            category="vitamin",
            usda_nutrient_id=1114,
            fda_daily_value=20.0,
        ),
    ]
    for n in items:
        db.add(n)
    db.commit()
    return {n.key: n for n in items}


def _create_global_food(
    db: Session,
    *,
    name: str,
    basis_unit: str = "g",
    basis_amount: float = 100.0,
    serving_size_g: float | None = None,
    package_weight_g: float | None = None,
    servings_per_package: float | None = None,
    calories_kcal: float = 0.0,
    protein_g: float = 0.0,
    carbs_g: float = 0.0,
    fat_g: float = 0.0,
    fiber_g: float | None = None,
    sodium_mg: float | None = None,
    portions: list[dict] | None = None,
    nutrients: dict[Nutrient, float] | None = None,
) -> Food:
    food = Food(
        owner_user_id=None,
        source="usda_foundation",
        name=name,
        basis_unit=basis_unit,
        basis_amount=basis_amount,
        serving_size_g=serving_size_g,
        package_weight_g=package_weight_g,
        servings_per_package=servings_per_package,
        calories_kcal=calories_kcal,
        protein_g=protein_g,
        carbs_g=carbs_g,
        fat_g=fat_g,
        fiber_g=fiber_g,
        sodium_mg=sodium_mg,
    )
    db.add(food)
    db.flush()

    for p in portions or []:
        db.add(
            FoodPortion(
                food_id=food.id,
                label=p["label"],
                gram_weight=p.get("gram_weight"),
                serving_multiplier=p.get("serving_multiplier"),
                is_default=p.get("is_default", False),
            )
        )

    for nutrient, amount in (nutrients or {}).items():
        db.add(
            FoodNutrient(
                food_id=food.id,
                nutrient_id=nutrient.id,
                amount_per_basis=amount,
            )
        )

    db.commit()
    db.refresh(food)
    return food


def test_unit_resolution_conversions_and_errors(db_session: Session) -> None:
    pasta = _create_global_food(
        db_session,
        name="Pasta Dry",
        basis_unit="g",
        basis_amount=100.0,
        serving_size_g=56.0,
        package_weight_g=454.0,
        servings_per_package=8.0,
        calories_kcal=350.0,
    )
    no_pkg = _create_global_food(
        db_session,
        name="Plain Apple",
        basis_unit="g",
        basis_amount=100.0,
        calories_kcal=52.0,
    )
    serving_food = _create_global_food(
        db_session,
        name="Protein Bar",
        basis_unit="serving",
        basis_amount=1.0,
        servings_per_package=12.0,
        calories_kcal=200.0,
        portions=[
            {"label": "half bar", "serving_multiplier": 0.5, "is_default": False},
        ],
    )

    grams, factor, label = resolve_food_unit(db_session, pasta, 2.0, "oz", None)
    assert grams == pytest.approx(2.0 * OZ_TO_G)
    assert factor == pytest.approx((2.0 * OZ_TO_G) / 100.0)
    assert label == "2 oz"

    grams, factor, label = resolve_food_unit(db_session, pasta, 1.0, "lb", None)
    assert grams == pytest.approx(LB_TO_G)
    assert factor == pytest.approx(LB_TO_G / 100.0)
    assert label == "1 lb"

    grams, factor, label = resolve_food_unit(db_session, pasta, 0.5, "package", None)
    assert grams == pytest.approx(227.0)
    assert factor == pytest.approx(2.27)
    assert label == "0.5 packages"

    grams, factor, label = resolve_food_unit(db_session, serving_food, 1.0, "package", None)
    assert grams is None
    assert factor == pytest.approx(12.0)
    assert label == "1 package"

    half_bar_id = serving_food.portions[0].id
    grams, factor, label = resolve_food_unit(db_session, serving_food, 3.0, "portion", half_bar_id)
    assert grams is None
    assert factor == pytest.approx(1.5)
    assert label == "3 × half bar"

    with pytest.raises(HTTPException) as exc:
        resolve_food_unit(db_session, no_pkg, 1.0, "package", None)
    assert exc.value.status_code == 400

    with pytest.raises(HTTPException) as exc:
        resolve_food_unit(db_session, no_pkg, 1.0, "serving", None)
    assert exc.value.status_code == 400

    with pytest.raises(HTTPException) as exc:
        resolve_food_unit(db_session, pasta, 1.0, "portion", half_bar_id)
    assert exc.value.status_code == 400


def test_mac_and_cheese_recipe_fractions_and_micronutrients(
    auth_client, db_session: Session
) -> None:
    client = auth_client()
    nutrients = _seed_nutrients(db_session)

    # 0.5 package of 454g = 227g (factor 2.27)
    pasta = _create_global_food(
        db_session,
        name="Elbow Macaroni",
        package_weight_g=454.0,
        servings_per_package=8.0,
        serving_size_g=56.75,
        calories_kcal=370.0,
        protein_g=13.0,
        carbs_g=74.0,
        fat_g=1.5,
        fiber_g=3.2,
        sodium_mg=6.0,
        nutrients={nutrients["iron"]: 3.3},
    )
    # 115g cheddar cheese (factor 1.15)
    cheddar = _create_global_food(
        db_session,
        name="Cheddar Cheese",
        calories_kcal=403.0,
        protein_g=25.0,
        carbs_g=1.3,
        fat_g=33.0,
        sodium_mg=621.0,
        nutrients={
            nutrients["calcium"]: 721.0,
            nutrients["vitamin_d"]: 0.6,
        },
    )
    # 1 portion ("1 cup" = 244g, factor 2.44)
    milk = _create_global_food(
        db_session,
        name="Whole Milk",
        calories_kcal=61.0,
        protein_g=3.2,
        carbs_g=4.8,
        fat_g=3.3,
        sodium_mg=43.0,
        portions=[{"label": "1 cup", "gram_weight": 244.0, "is_default": True}],
        nutrients={
            nutrients["calcium"]: 113.0,
            nutrients["vitamin_d"]: 1.3,
        },
    )
    cup_id = milk.portions[0].id

    resp = client.post(
        "/api/recipes",
        json={
            "name": "Mac and Cheese",
            "instructions": "Boil pasta, melt cheese with milk.",
            "servings_yield": 4,
            "ingredients": [
                {"ingredient_food_id": pasta.id, "quantity": 0.5, "unit_type": "package"},
                {"ingredient_food_id": cheddar.id, "quantity": 115, "unit_type": "g"},
                {
                    "ingredient_food_id": milk.id,
                    "quantity": 1,
                    "unit_type": "portion",
                    "portion_id": cup_id,
                },
            ],
        },
    )
    assert resp.status_code == 201, resp.text
    data = resp.json()

    expected_kcal = 2.27 * 370.0 + 1.15 * 403.0 + 2.44 * 61.0
    expected_protein = 2.27 * 13.0 + 1.15 * 25.0 + 2.44 * 3.2
    expected_carbs = 2.27 * 74.0 + 1.15 * 1.3 + 2.44 * 4.8
    expected_fat = 2.27 * 1.5 + 1.15 * 33.0 + 2.44 * 3.3
    expected_fiber = 2.27 * 3.2
    expected_sodium = 2.27 * 6.0 + 1.15 * 621.0 + 2.44 * 43.0
    expected_calcium = 1.15 * 721.0 + 2.44 * 113.0
    expected_iron = 2.27 * 3.3
    expected_vit_d = 1.15 * 0.6 + 2.44 * 1.3

    assert data["total_macros"]["calories_kcal"] == pytest.approx(expected_kcal)
    assert data["total_macros"]["protein_g"] == pytest.approx(expected_protein)
    assert data["total_macros"]["carbs_g"] == pytest.approx(expected_carbs)
    assert data["total_macros"]["fat_g"] == pytest.approx(expected_fat)
    assert data["total_macros"]["fiber_g"] == pytest.approx(expected_fiber)
    assert data["total_macros"]["sodium_mg"] == pytest.approx(expected_sodium)

    assert data["per_serving"]["calories_kcal"] == pytest.approx(expected_kcal / 4.0)
    assert data["per_serving"]["protein_g"] == pytest.approx(expected_protein / 4.0)
    assert data["per_serving"]["carbs_g"] == pytest.approx(expected_carbs / 4.0)
    assert data["per_serving"]["fat_g"] == pytest.approx(expected_fat / 4.0)

    total_micros = {m["key"]: m for m in data["micronutrients_total"]}
    serving_micros = {m["key"]: m for m in data["micronutrients_per_serving"]}
    assert total_micros["calcium"]["amount"] == pytest.approx(expected_calcium)
    assert total_micros["iron"]["amount"] == pytest.approx(expected_iron)
    assert total_micros["vitamin_d"]["amount"] == pytest.approx(expected_vit_d)
    assert serving_micros["calcium"]["amount"] == pytest.approx(expected_calcium / 4.0)
    assert serving_micros["calcium"]["percent_dv"] == pytest.approx(
        ((expected_calcium / 4.0) / 1300.0) * 100.0, abs=0.05
    )

    assert data["basis_unit"] == "serving"
    assert data["basis_amount"] == 1.0
    fts_hits = db_session.execute(
        text("SELECT food_id FROM foods_fts WHERE food_id = :fid"),
        {"fid": data["food_id"]},
    ).all()
    assert len(fts_hits) == 1

    # Soft delete archives backing food and removes from FTS and list.
    del_resp = client.delete(f"/api/recipes/{data['id']}")
    assert del_resp.status_code == 204

    list_resp = client.get("/api/recipes")
    assert list_resp.status_code == 200
    assert list_resp.json() == []

    fts_after = db_session.execute(
        text("SELECT food_id FROM foods_fts WHERE food_id = :fid"),
        {"fid": data["food_id"]},
    ).all()
    assert fts_after == []

    archived_food = db_session.get(Food, data["food_id"])
    assert archived_food is not None and archived_food.is_archived is True


def test_nested_recipe_recalculation_and_cycle_detection(
    auth_client, db_session: Session
) -> None:
    client = auth_client()
    tomato = _create_global_food(
        db_session,
        name="Crushed Tomato",
        calories_kcal=30.0,
        protein_g=1.0,
        carbs_g=6.0,
        fat_g=0.2,
    )
    pasta = _create_global_food(
        db_session,
        name="Spaghetti",
        calories_kcal=360.0,
        protein_g=12.0,
        carbs_g=72.0,
        fat_g=1.5,
    )

    # Recipe B: Marinara Sauce (2 servings, 200g tomato = 60 kcal total, 30 kcal/serving)
    b_resp = client.post(
        "/api/recipes",
        json={
            "name": "Marinara Sauce",
            "servings_yield": 2,
            "ingredients": [
                {"ingredient_food_id": tomato.id, "quantity": 200, "unit_type": "g"}
            ],
        },
    )
    assert b_resp.status_code == 201
    b = b_resp.json()
    assert b["per_serving"]["calories_kcal"] == pytest.approx(30.0)

    # Recipe A: Pasta with Marinara (1 serving = 100g pasta + 1 serving of B)
    a_resp = client.post(
        "/api/recipes",
        json={
            "name": "Pasta with Marinara",
            "servings_yield": 1,
            "ingredients": [
                {"ingredient_food_id": pasta.id, "quantity": 100, "unit_type": "g"},
                {"ingredient_food_id": b["food_id"], "quantity": 1, "unit_type": "serving"},
            ],
        },
    )
    assert a_resp.status_code == 201
    a = a_resp.json()
    assert a["per_serving"]["calories_kcal"] == pytest.approx(390.0)

    # Update Recipe B to 400g tomato (120 kcal total, 60 kcal/serving) -> A auto-recalculates to 420 kcal.
    b_upd = client.put(
        f"/api/recipes/{b['id']}",
        json={
            "name": "Marinara Sauce",
            "servings_yield": 2,
            "ingredients": [
                {"ingredient_food_id": tomato.id, "quantity": 400, "unit_type": "g"}
            ],
        },
    )
    assert b_upd.status_code == 200
    assert b_upd.json()["per_serving"]["calories_kcal"] == pytest.approx(60.0)

    a_after = client.get(f"/api/recipes/{a['id']}")
    assert a_after.status_code == 200
    assert a_after.json()["per_serving"]["calories_kcal"] == pytest.approx(420.0)

    # Cycle detection: updating B to include A must return 400.
    cycle_resp = client.put(
        f"/api/recipes/{b['id']}",
        json={
            "name": "Marinara Sauce",
            "servings_yield": 2,
            "ingredients": [
                {"ingredient_food_id": a["food_id"], "quantity": 1, "unit_type": "serving"}
            ],
        },
    )
    assert cycle_resp.status_code == 400
    assert "circular" in cycle_resp.json()["detail"].lower()

    # Self-reference cycle must also return 400.
    self_cycle = client.put(
        f"/api/recipes/{b['id']}",
        json={
            "name": "Marinara Sauce",
            "servings_yield": 2,
            "ingredients": [
                {"ingredient_food_id": b["food_id"], "quantity": 1, "unit_type": "serving"}
            ],
        },
    )
    assert self_cycle.status_code == 400


def test_cooked_weight_recipe_logged_by_grams_and_servings(
    auth_client, db_session: Session
) -> None:
    client = auth_client()
    rice = _create_global_food(
        db_session,
        name="Dry Rice",
        calories_kcal=360.0,
        protein_g=7.0,
        carbs_g=80.0,
        fat_g=0.6,
    )
    # 200g dry rice = 720 kcal; cooked weight = 600g; yield = 4 servings (150g/serving = 180 kcal)
    r_resp = client.post(
        "/api/recipes",
        json={
            "name": "Cooked Rice Pot",
            "servings_yield": 4,
            "total_cooked_weight_g": 600,
            "ingredients": [
                {"ingredient_food_id": rice.id, "quantity": 200, "unit_type": "g"}
            ],
        },
    )
    assert r_resp.status_code == 201
    r = r_resp.json()
    assert r["basis_unit"] == "g"
    assert r["basis_amount"] == 100.0
    assert r["serving_size_g"] == pytest.approx(150.0)

    today = date.today().isoformat()
    log_g = client.post(
        "/api/logs",
        json={
            "log_date": today,
            "meal_slot": "lunch",
            "food_id": r["food_id"],
            "quantity": 150,
            "unit_type": "g",
        },
    )
    assert log_g.status_code == 201
    assert log_g.json()["calories_kcal"] == pytest.approx(180.0)
    assert log_g.json()["resolved_grams"] == pytest.approx(150.0)

    log_s = client.post(
        "/api/logs",
        json={
            "log_date": today,
            "meal_slot": "dinner",
            "food_id": r["food_id"],
            "quantity": 1,
            "unit_type": "serving",
        },
    )
    assert log_s.status_code == 201
    assert log_s.json()["calories_kcal"] == pytest.approx(180.0)
    assert log_s.json()["resolved_grams"] == pytest.approx(150.0)


def test_diary_snapshot_immutability_micronutrients_copy_day_and_summary(
    auth_client, db_session: Session
) -> None:
    client = auth_client()
    nutrients = _seed_nutrients(db_session)

    oats = _create_global_food(
        db_session,
        name="Rolled Oats",
        calories_kcal=389.0,
        protein_g=16.9,
        carbs_g=66.3,
        fat_g=6.9,
        fiber_g=10.6,
        nutrients={nutrients["iron"]: 4.7, nutrients["calcium"]: 54.0},
    )
    mystery = _create_global_food(
        db_session,
        name="Mystery Snack",
        calories_kcal=200.0,
        protein_g=5.0,
        carbs_g=25.0,
        fat_g=9.0,
        nutrients={nutrients["calcium"]: 100.0},
    )

    today = date.today()
    yesterday = today - timedelta(days=1)
    y_str = yesterday.isoformat()
    t_str = today.isoformat()

    log1_resp = client.post(
        "/api/logs",
        json={
            "log_date": y_str,
            "meal_slot": "breakfast",
            "food_id": oats.id,
            "quantity": 50,
            "unit_type": "g",
        },
    )
    assert log1_resp.status_code == 201
    log1 = log1_resp.json()
    assert log1["calories_kcal"] == pytest.approx(194.5)
    assert log1["micronutrients"]["iron"] == pytest.approx(2.35)

    log2_resp = client.post(
        "/api/logs",
        json={
            "log_date": y_str,
            "meal_slot": "snack",
            "food_id": mystery.id,
            "quantity": 100,
            "unit_type": "g",
        },
    )
    assert log2_resp.status_code == 201

    # Mutate underlying food calories & iron after logging -> snapshot must stay immutable!
    oats.calories_kcal = 999.0
    oats.nutrient_values[0].amount_per_basis = 99.0
    db_session.commit()

    diary_y = client.get(f"/api/logs?date={y_str}")
    assert diary_y.status_code == 200
    d = diary_y.json()
    assert d["entry_count"] == 2
    assert d["totals"]["calories_kcal"] == pytest.approx(394.5)
    assert len(d["meals"]["breakfast"]) == 1
    assert len(d["meals"]["snack"]) == 1

    micros = {m["key"]: m for m in d["micronutrients"]}
    assert micros["calcium"]["total_amount"] == pytest.approx(127.0)
    assert micros["calcium"]["entry_count"] == 2
    assert micros["calcium"]["total_entries"] == 2
    assert micros["iron"]["total_amount"] == pytest.approx(2.35)
    assert micros["iron"]["entry_count"] == 1
    assert micros["iron"]["total_entries"] == 2

    # Inject an unknown micronutrient key to verify graceful fallback metadata.
    raw_log = db_session.get(FoodLog, log1["id"])
    assert raw_log is not None
    raw_log.micronutrients_json = '{"iron": 2.35, "calcium": 27.0, "mystery_factor": 12.5}'
    db_session.commit()
    diary_y2 = client.get(f"/api/logs?date={y_str}").json()
    micros2 = {m["key"]: m for m in diary_y2["micronutrients"]}
    assert micros2["mystery_factor"]["name"] == "Mystery Factor"
    assert micros2["mystery_factor"]["total_amount"] == pytest.approx(12.5)
    assert micros2["mystery_factor"]["fda_daily_value"] is None

    # PATCH meal_slot only does NOT recalculate from mutated food.
    patch_slot = client.patch(f"/api/logs/{log1['id']}", json={"meal_slot": "lunch"})
    assert patch_slot.status_code == 200
    assert patch_slot.json()["meal_slot"] == "lunch"
    assert patch_slot.json()["calories_kcal"] == pytest.approx(194.5)

    # copy-day filtered by meal_slots
    copy_filtered = client.post(
        "/api/logs/copy-day",
        json={"source_date": y_str, "target_date": t_str, "meal_slots": ["lunch"]},
    )
    assert copy_filtered.status_code == 200
    assert copy_filtered.json() == {"copied_count": 1}

    # copy-day all slots into tomorrow
    tomorrow = (today + timedelta(days=1)).isoformat()
    copy_all = client.post(
        "/api/logs/copy-day",
        json={"source_date": y_str, "target_date": tomorrow},
    )
    assert copy_all.status_code == 200
    assert copy_all.json() == {"copied_count": 2}

    diary_t = client.get(f"/api/logs?date={t_str}").json()
    assert diary_t["entry_count"] == 1
    assert diary_t["totals"]["calories_kcal"] == pytest.approx(194.5)

    # Summary endpoint
    summary = client.get("/api/logs/summary?days=30")
    assert summary.status_code == 200
    pts = summary.json()
    dates = [p["date"] for p in pts]
    assert dates == sorted(dates)
    assert y_str in dates and t_str in dates


def test_weight_upsert_moving_average_and_delete(auth_client) -> None:
    client = auth_client()
    today = date.today()
    d_minus_10 = (today - timedelta(days=10)).isoformat()
    d_minus_6 = (today - timedelta(days=6)).isoformat()
    d_minus_2 = (today - timedelta(days=2)).isoformat()
    d_today = today.isoformat()

    assert client.post("/api/weight", json={"log_date": d_minus_10, "weight_kg": 80.0}).status_code == 200
    assert client.post("/api/weight", json={"log_date": d_minus_6, "weight_kg": 79.0}).status_code == 200
    assert client.post("/api/weight", json={"log_date": d_minus_2, "weight_kg": 78.0}).status_code == 200
    r_today = client.post(
        "/api/weight",
        json={"log_date": d_today, "weight_kg": 77.0, "note": "morning"},
    )
    assert r_today.status_code == 200
    # Upsert same date overwrites value and note.
    r_upsert = client.post(
        "/api/weight",
        json={"log_date": d_today, "weight_kg": 76.0, "note": "updated"},
    )
    assert r_upsert.status_code == 200
    assert r_upsert.json()["id"] == r_today.json()["id"]
    assert r_upsert.json()["weight_kg"] == pytest.approx(76.0)
    assert r_upsert.json()["note"] == "updated"

    hist = client.get("/api/weight?days=90")
    assert hist.status_code == 200
    data = hist.json()
    assert len(data["entries"]) == 4

    avg_by_date = {p["log_date"]: p["avg_weight_kg"] for p in data["moving_avg_7d"]}
    assert avg_by_date[d_minus_10] == pytest.approx(80.0)
    assert avg_by_date[d_minus_6] == pytest.approx((80.0 + 79.0) / 2.0)
    assert avg_by_date[d_minus_2] == pytest.approx((79.0 + 78.0) / 2.0)
    assert avg_by_date[d_today] == pytest.approx((79.0 + 78.0 + 76.0) / 3.0)

    del_resp = client.delete(f"/api/weight/{r_today.json()['id']}")
    assert del_resp.status_code == 204


def test_multi_user_isolation(client: TestClient, db_session: Session) -> None:
    shared_food = _create_global_food(
        db_session,
        name="Banana",
        calories_kcal=89.0,
        protein_g=1.1,
        carbs_g=22.8,
        fat_g=0.3,
    )

    # Register User A
    r_a = client.post(
        "/api/auth/register",
        json={"email": "alice@example.com", "display_name": "Alice", "password": "password123"},
    )
    assert r_a.status_code == 201

    recipe_a = client.post(
        "/api/recipes",
        json={
            "name": "Alice Smoothie",
            "servings_yield": 1,
            "ingredients": [
                {"ingredient_food_id": shared_food.id, "quantity": 100, "unit_type": "g"}
            ],
        },
    )
    assert recipe_a.status_code == 201
    ra_id = recipe_a.json()["id"]
    ra_food_id = recipe_a.json()["food_id"]

    today = date.today().isoformat()
    log_a = client.post(
        "/api/logs",
        json={
            "log_date": today,
            "meal_slot": "breakfast",
            "food_id": shared_food.id,
            "quantity": 100,
            "unit_type": "g",
        },
    )
    assert log_a.status_code == 201
    la_id = log_a.json()["id"]

    weight_a = client.post("/api/weight", json={"log_date": today, "weight_kg": 65.0})
    assert weight_a.status_code == 200
    wa_id = weight_a.json()["id"]

    # Register User B (switches active cookie to User B)
    r_b = client.post(
        "/api/auth/register",
        json={"email": "bob@example.com", "display_name": "Bob", "password": "password123"},
    )
    assert r_b.status_code == 201

    # User B cannot see/edit/delete Alice's recipe or use Alice's recipe food.
    assert client.get("/api/recipes").json() == []
    assert client.get(f"/api/recipes/{ra_id}").status_code in (403, 404)
    assert (
        client.put(
            f"/api/recipes/{ra_id}",
            json={
                "name": "Stolen",
                "servings_yield": 1,
                "ingredients": [],
            },
        ).status_code
        in (403, 404)
    )
    assert client.delete(f"/api/recipes/{ra_id}").status_code in (403, 404)
    assert (
        client.post(
            "/api/logs",
            json={
                "log_date": today,
                "meal_slot": "lunch",
                "food_id": ra_food_id,
                "quantity": 1,
                "unit_type": "serving",
            },
        ).status_code
        in (403, 404)
    )

    # User B cannot see/edit/delete Alice's logs or weight.
    assert client.get(f"/api/logs?date={today}").json()["entry_count"] == 0
    assert client.patch(f"/api/logs/{la_id}", json={"meal_slot": "dinner"}).status_code in (403, 404)
    assert client.delete(f"/api/logs/{la_id}").status_code in (403, 404)

    assert client.get("/api/weight?days=90").json()["entries"] == []
    assert client.delete(f"/api/weight/{wa_id}").status_code in (403, 404)


def test_shared_recipes_and_foods_read_only_and_private_diaries(
    client: TestClient, db_session: Session
) -> None:
    # Register Alice (User A)
    r_a = client.post(
        "/api/auth/register",
        json={"email": "alice_share@example.com", "display_name": "Alice", "password": "password123"},
    )
    assert r_a.status_code == 201
    alice_id = r_a.json()["id"]

    # Register Bob (User B)
    r_b = client.post(
        "/api/auth/register",
        json={"email": "bob_share@example.com", "display_name": "Bob", "password": "password123"},
    )
    assert r_b.status_code == 201
    bob_id = r_b.json()["id"]

    # Log back in as Alice and create a private food + recipe + diary log + weight log.
    assert (
        client.post(
            "/api/auth/login",
            json={"email": "alice_share@example.com", "password": "password123"},
        ).status_code
        == 200
    )

    alice_sauce = Food(
        owner_user_id=alice_id,
        source="custom",
        name="Alice Secret Sauce",
        basis_unit="g",
        basis_amount=100.0,
        calories_kcal=120.0,
        protein_g=2.0,
        carbs_g=10.0,
        fat_g=8.0,
    )
    db_session.add(alice_sauce)
    db_session.commit()
    db_session.refresh(alice_sauce)

    ra_resp = client.post(
        "/api/recipes",
        json={
            "name": "Alice Pasta Bake",
            "servings_yield": 2,
            "ingredients": [
                {"ingredient_food_id": alice_sauce.id, "quantity": 200, "unit_type": "g"}
            ],
        },
    )
    assert ra_resp.status_code == 201, ra_resp.text
    ra = ra_resp.json()
    assert ra["owner_user_id"] == alice_id
    assert ra["owner_name"] is None
    assert ra["is_owner"] is True
    assert ra["per_serving"]["calories_kcal"] == pytest.approx(120.0)

    today = date.today().isoformat()
    alice_log = client.post(
        "/api/logs",
        json={
            "log_date": today,
            "meal_slot": "dinner",
            "food_id": ra["food_id"],
            "quantity": 1,
            "unit_type": "serving",
        },
    )
    assert alice_log.status_code == 201
    alice_log_id = alice_log.json()["id"]

    alice_weight = client.post("/api/weight", json={"log_date": today, "weight_kg": 62.5})
    assert alice_weight.status_code == 200
    alice_weight_id = alice_weight.json()["id"]

    # Alice enables sharing with Bob.
    share_resp = client.put(f"/api/sharing/{bob_id}", json={"enabled": True})
    assert share_resp.status_code == 200
    assert share_resp.json() == {"target_user_id": bob_id, "enabled": True}

    # Log in as Bob.
    assert (
        client.post(
            "/api/auth/login",
            json={"email": "bob_share@example.com", "password": "password123"},
        ).status_code
        == 200
    )

    # Bob lists & views Alice's shared recipe.
    bob_list = client.get("/api/recipes")
    assert bob_list.status_code == 200
    assert len(bob_list.json()) == 1
    shared_summary = bob_list.json()[0]
    assert shared_summary["id"] == ra["id"]
    assert shared_summary["owner_user_id"] == alice_id
    assert shared_summary["owner_name"] == "Alice"
    assert shared_summary["is_owner"] is False

    bob_detail = client.get(f"/api/recipes/{ra['id']}")
    assert bob_detail.status_code == 200
    assert bob_detail.json()["owner_user_id"] == alice_id
    assert bob_detail.json()["owner_name"] == "Alice"
    assert bob_detail.json()["is_owner"] is False

    # Bob can log Alice's shared recipe AND shared food to his own diary.
    log_shared_recipe = client.post(
        "/api/logs",
        json={
            "log_date": today,
            "meal_slot": "lunch",
            "food_id": ra["food_id"],
            "quantity": 1,
            "unit_type": "serving",
        },
    )
    assert log_shared_recipe.status_code == 201
    assert log_shared_recipe.json()["calories_kcal"] == pytest.approx(120.0)

    log_shared_food = client.post(
        "/api/logs",
        json={
            "log_date": today,
            "meal_slot": "snack",
            "food_id": alice_sauce.id,
            "quantity": 50,
            "unit_type": "g",
        },
    )
    assert log_shared_food.status_code == 201
    assert log_shared_food.json()["calories_kcal"] == pytest.approx(60.0)

    # Bob creates his own recipe using Alice's shared food AND Alice's shared recipe.
    bob_recipe_resp = client.post(
        "/api/recipes",
        json={
            "name": "Bob Loaded Bowl",
            "servings_yield": 1,
            "ingredients": [
                {"ingredient_food_id": alice_sauce.id, "quantity": 50, "unit_type": "g"},
                {"ingredient_food_id": ra["food_id"], "quantity": 1, "unit_type": "serving"},
            ],
        },
    )
    assert bob_recipe_resp.status_code == 201, bob_recipe_resp.text
    bob_recipe = bob_recipe_resp.json()
    assert bob_recipe["is_owner"] is True
    assert bob_recipe["owner_name"] is None
    assert bob_recipe["per_serving"]["calories_kcal"] == pytest.approx(180.0)

    # Bob receives 403 trying to edit or delete Alice's shared recipe.
    assert (
        client.put(
            f"/api/recipes/{ra['id']}",
            json={"name": "Hacked", "servings_yield": 2, "ingredients": []},
        ).status_code
        == 403
    )
    assert client.delete(f"/api/recipes/{ra['id']}").status_code == 403

    # Alice's diary logs and weight logs remain strictly private from Bob.
    bob_diary = client.get(f"/api/logs?date={today}").json()
    bob_log_ids = {e["id"] for slot in bob_diary["meals"].values() for e in slot}
    assert alice_log_id not in bob_log_ids
    assert client.patch(f"/api/logs/{alice_log_id}", json={"meal_slot": "breakfast"}).status_code == 404
    assert client.delete(f"/api/logs/{alice_log_id}").status_code == 404

    assert client.get("/api/weight?days=90").json()["entries"] == []
    assert client.delete(f"/api/weight/{alice_weight_id}").status_code == 404


def test_net_carbs_calculation_and_goal_exclusions(
    auth_client, db_session: Session
) -> None:
    client = auth_client()

    n_sa = Nutrient(
        key="sugar_alcohols",
        name="Sugar Alcohols",
        unit="g",
        category="other",
        usda_nutrient_id=1086,
        off_key="polyols",
        fda_daily_value=None,
    )
    n_allulose = Nutrient(
        key="allulose",
        name="Allulose",
        unit="g",
        category="other",
        usda_nutrient_id=None,
        off_key="allulose",
        fda_daily_value=None,
    )
    n_fructose = Nutrient(
        key="fructose",
        name="Fructose",
        unit="g",
        category="other",
        usda_nutrient_id=1012,
        off_key="fructose",
        fda_daily_value=None,
    )
    db_session.add_all([n_sa, n_allulose, n_fructose])
    db_session.commit()

    keto_bar = _create_global_food(
        db_session,
        name="Keto Bar",
        basis_unit="serving",
        basis_amount=1.0,
        calories_kcal=180.0,
        protein_g=12.0,
        carbs_g=25.0,
        fat_g=9.0,
        fiber_g=8.0,
        nutrients={n_sa: 6.0, n_allulose: 4.0, n_fructose: 2.0},
    )

    today = date.today().isoformat()
    log_resp = client.post(
        "/api/logs",
        json={
            "log_date": today,
            "meal_slot": "snack",
            "food_id": keto_bar.id,
            "quantity": 1,
            "unit_type": "serving",
        },
    )
    assert log_resp.status_code == 201, log_resp.text
    # Defaults: exclude fiber, sugar alcohols, allulose (not fructose) -> 25 - 8 - 6 - 4 = 7
    assert log_resp.json()["net_carbs_g"] == pytest.approx(7.0)

    diary_default = client.get(f"/api/logs?date={today}").json()
    assert diary_default["goals"]["carb_mode"] == "total"
    assert diary_default["goals"]["exclude_fiber"] is True
    assert diary_default["goals"]["exclude_sugar_alcohols"] is True
    assert diary_default["goals"]["exclude_allulose"] is True
    assert diary_default["goals"]["exclude_fructose"] is False
    assert diary_default["totals"]["carbs_g"] == pytest.approx(25.0)
    assert diary_default["totals"]["fiber_g"] == pytest.approx(8.0)
    assert diary_default["totals"]["sugar_alcohols_g"] == pytest.approx(6.0)
    assert diary_default["totals"]["allulose_g"] == pytest.approx(4.0)
    assert diary_default["totals"]["fructose_g"] == pytest.approx(2.0)
    assert diary_default["totals"]["net_carbs_g"] == pytest.approx(7.0)
    assert diary_default["meals"]["snack"][0]["net_carbs_g"] == pytest.approx(7.0)

    summary_default = client.get("/api/logs/summary?days=7").json()
    assert summary_default[0]["net_carbs_g"] == pytest.approx(7.0)

    # Enable net mode + exclude fructose -> 25 - 8 - 6 - 4 - 2 = 5
    upd = client.put(
        "/api/goals",
        json={
            "calories_kcal": 2000,
            "protein_g": 150,
            "carbs_g": 50,
            "fat_g": 65,
            "fiber_g": 28,
            "sodium_mg": 2300,
            "sugar_g": 50,
            "carb_mode": "net",
            "exclude_fiber": True,
            "exclude_sugar_alcohols": True,
            "exclude_allulose": True,
            "exclude_fructose": True,
        },
    )
    assert upd.status_code == 200
    diary_fructose = client.get(f"/api/logs?date={today}").json()
    assert diary_fructose["goals"]["carb_mode"] == "net"
    assert diary_fructose["goals"]["exclude_fructose"] is True
    assert diary_fructose["totals"]["net_carbs_g"] == pytest.approx(5.0)
    assert diary_fructose["meals"]["snack"][0]["net_carbs_g"] == pytest.approx(5.0)

    # Fiber only -> 25 - 8 = 17
    upd_fiber = client.put(
        "/api/goals",
        json={
            "calories_kcal": 2000,
            "protein_g": 150,
            "carbs_g": 50,
            "fat_g": 65,
            "fiber_g": 28,
            "sodium_mg": 2300,
            "sugar_g": 50,
            "carb_mode": "net",
            "exclude_fiber": True,
            "exclude_sugar_alcohols": False,
            "exclude_allulose": False,
            "exclude_fructose": False,
        },
    )
    assert upd_fiber.status_code == 200
    diary_fiber = client.get(f"/api/logs?date={today}").json()
    assert diary_fiber["totals"]["net_carbs_g"] == pytest.approx(17.0)
    assert client.get("/api/logs/summary?days=7").json()[0]["net_carbs_g"] == pytest.approx(17.0)

    # Clamp at 0 when exclusions exceed total carbs.
    over_excluded = _create_global_food(
        db_session,
        name="Weird Fiber Label",
        basis_unit="serving",
        basis_amount=1.0,
        calories_kcal=40.0,
        carbs_g=5.0,
        fiber_g=8.0,
        nutrients={n_sa: 4.0},
    )
    client.put(
        "/api/goals",
        json={
            "calories_kcal": 2000,
            "protein_g": 150,
            "carbs_g": 50,
            "fat_g": 65,
            "fiber_g": 28,
            "sodium_mg": 2300,
            "sugar_g": 50,
            "carb_mode": "net",
            "exclude_fiber": True,
            "exclude_sugar_alcohols": True,
            "exclude_allulose": True,
            "exclude_fructose": True,
        },
    )
    clamp_resp = client.post(
        "/api/logs",
        json={
            "log_date": today,
            "meal_slot": "breakfast",
            "food_id": over_excluded.id,
            "quantity": 1,
            "unit_type": "serving",
        },
    )
    assert clamp_resp.status_code == 201
    assert clamp_resp.json()["net_carbs_g"] == pytest.approx(0.0)


def test_recipe_categories_tags_filtering_fts_and_image_urls(
    client: TestClient, db_session: Session
) -> None:
    # Register Alice and Bob
    r_a = client.post(
        "/api/auth/register",
        json={"email": "alice_cat@example.com", "display_name": "Alice", "password": "password123"},
    )
    assert r_a.status_code == 201
    r_b = client.post(
        "/api/auth/register",
        json={"email": "bob_cat@example.com", "display_name": "Bob", "password": "password123"},
    )
    assert r_b.status_code == 201
    bob_id = r_b.json()["id"]

    assert (
        client.post(
            "/api/auth/login",
            json={"email": "alice_cat@example.com", "password": "password123"},
        ).status_code
        == 200
    )

    broth = _create_global_food(
        db_session,
        name="Chicken Broth",
        calories_kcal=15.0,
        protein_g=1.5,
        carbs_g=1.0,
        fat_g=0.5,
    )

    # Create categorized & tagged recipe (with extra spaces/dupes/empty strings).
    r1_resp = client.post(
        "/api/recipes",
        json={
            "name": "Winter Soup",
            "category": "  Main   Dish  ",
            "tags": ["  High  Protein ", "high protein", "", "KETO", "  "],
            "servings_yield": 2,
            "ingredients": [
                {"ingredient_food_id": broth.id, "quantity": 200, "unit_type": "g"}
            ],
        },
    )
    assert r1_resp.status_code == 201, r1_resp.text
    r1 = r1_resp.json()
    assert r1["category"] == "Main Dish"
    assert r1["tags"] == ["high protein", "keto"]
    assert r1["image_url"] is None

    # Create uncategorized recipe.
    r2_resp = client.post(
        "/api/recipes",
        json={
            "name": "Simple Broth Cup",
            "category": "   ",
            "tags": ["Quick"],
            "servings_yield": 1,
            "ingredients": [
                {"ingredient_food_id": broth.id, "quantity": 100, "unit_type": "g"}
            ],
        },
    )
    assert r2_resp.status_code == 201, r2_resp.text
    r2 = r2_resp.json()
    assert r2["category"] is None
    assert r2["tags"] == ["quick"]

    # Tag exceeding 32 chars is rejected.
    bad_tag = client.post(
        "/api/recipes",
        json={
            "name": "Bad Tag Recipe",
            "tags": ["x" * 33],
            "servings_yield": 1,
            "ingredients": [],
        },
    )
    assert bad_tag.status_code == 400

    # Filtering: category, uncategorized, tag, and q (name/category/tag).
    by_cat = client.get("/api/recipes?category=main%20dish").json()
    assert [r["id"] for r in by_cat] == [r1["id"]]

    by_uncat = client.get("/api/recipes?category=uncategorized").json()
    assert [r["id"] for r in by_uncat] == [r2["id"]]

    by_tag = client.get("/api/recipes?tag=HIGH%20PROTEIN").json()
    assert [r["id"] for r in by_tag] == [r1["id"]]

    by_q_name = client.get("/api/recipes?q=broth").json()
    assert [r["id"] for r in by_q_name] == [r2["id"]]

    by_q_cat = client.get("/api/recipes?q=dish").json()
    assert [r["id"] for r in by_q_cat] == [r1["id"]]

    by_q_tag = client.get("/api/recipes?q=keto").json()
    assert [r["id"] for r in by_q_tag] == [r1["id"]]

    # Update category & tags.
    r1_upd = client.put(
        f"/api/recipes/{r1['id']}",
        json={
            "name": "Winter Soup",
            "category": "Comfort Food",
            "tags": ["Cozy", "  keto  "],
            "servings_yield": 2,
            "ingredients": [
                {"ingredient_food_id": broth.id, "quantity": 200, "unit_type": "g"}
            ],
        },
    )
    assert r1_upd.status_code == 200, r1_upd.text
    assert r1_upd.json()["category"] == "Comfort Food"
    assert r1_upd.json()["tags"] == ["cozy", "keto"]

    # FTS index matches updated recipe category.
    fts_hits = db_session.execute(
        text("SELECT food_id FROM foods_fts WHERE foods_fts MATCH :q"),
        {"q": "Comfort"},
    ).scalars().all()
    assert r1["food_id"] in fts_hits

    # Upload a minimal valid JPEG thumbnail for Alice's recipe.
    minimal_jpeg = (
        b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x01\x00`\x00`\x00\x00"
        b"\xff\xdb\x00C\x00\x08\x06\x06\x07\x06\x05\x08\x07\x07\x07\t\t"
        b"\xff\xd9"
    )
    img_resp = client.post(
        f"/api/foods/{r1['food_id']}/image",
        files={"image": ("soup.jpg", minimal_jpeg, "image/jpeg")},
    )
    assert img_resp.status_code == 200, img_resp.text
    image_url = img_resp.json()["image_url"]
    assert image_url.startswith("/api/images/")

    # image_url appears on Alice's recipe list & detail.
    alice_list = {r["id"]: r for r in client.get("/api/recipes").json()}
    assert alice_list[r1["id"]]["image_url"] == image_url
    assert alice_list[r2["id"]]["image_url"] is None
    assert client.get(f"/api/recipes/{r1['id']}").json()["image_url"] == image_url

    # Share with Bob -> Bob sees image_url on shared recipe list, detail, and diary log.
    assert client.put(f"/api/sharing/{bob_id}", json={"enabled": True}).status_code == 200
    assert (
        client.post(
            "/api/auth/login",
            json={"email": "bob_cat@example.com", "password": "password123"},
        ).status_code
        == 200
    )

    bob_list = {r["id"]: r for r in client.get("/api/recipes").json()}
    assert bob_list[r1["id"]]["image_url"] == image_url
    assert bob_list[r1["id"]]["category"] == "Comfort Food"
    assert bob_list[r1["id"]]["tags"] == ["cozy", "keto"]
    assert client.get(f"/api/recipes/{r1['id']}").json()["image_url"] == image_url

    today = date.today().isoformat()
    log_resp = client.post(
        "/api/logs",
        json={
            "log_date": today,
            "meal_slot": "lunch",
            "food_id": r1["food_id"],
            "quantity": 1,
            "unit_type": "serving",
        },
    )
    assert log_resp.status_code == 201, log_resp.text
    log_id = log_resp.json()["id"]
    assert log_resp.json()["image_url"] == image_url

    patch_resp = client.patch(f"/api/logs/{log_id}", json={"meal_slot": "dinner"})
    assert patch_resp.status_code == 200
    assert patch_resp.json()["image_url"] == image_url

    diary_resp = client.get(f"/api/logs?date={today}").json()
    assert diary_resp["meals"]["dinner"][0]["image_url"] == image_url


def test_nutrition_stats_empty_adherence_streaks_trends_and_isolation(
    client: TestClient, db_session: Session
) -> None:
    # Register Alice
    r_a = client.post(
        "/api/auth/register",
        json={"email": "alice_stats@example.com", "display_name": "Alice", "password": "password123"},
    )
    assert r_a.status_code == 201

    # 1. Empty range returns zeros cleanly.
    empty = client.get("/api/logs/stats?days=14")
    assert empty.status_code == 200, empty.text
    e = empty.json()
    assert e["days"] == 14
    assert e["logged_days"] == 0
    assert e["logging_streak_days"] == 0
    assert e["longest_streak_days"] == 0
    assert e["overall_adherence_pct"] == pytest.approx(0.0)
    assert e["daily"] == []
    assert e["micronutrient_averages"] == []
    assert len(e["kpis"]) == 7
    assert all(k["trend_pct"] is None and k["days_met"] == 0 for k in e["kpis"])

    # Seed nutrients for micronutrient averages.
    iron = Nutrient(
        key="iron", name="Iron", unit="mg", category="mineral", usda_nutrient_id=1089, fda_daily_value=18.0
    )
    vit_c = Nutrient(
        key="vitamin_c", name="Vitamin C", unit="mg", category="vitamin", usda_nutrient_id=1162, fda_daily_value=90.0
    )
    sa = Nutrient(
        key="sugar_alcohols", name="Sugar Alcohols", unit="g", category="other", usda_nutrient_id=1086
    )
    db_session.add_all([iron, vit_c, sa])
    db_session.commit()

    today = date.today()
    d_minus_6 = today - timedelta(days=6)
    d_minus_5 = today - timedelta(days=5)
    d_minus_4 = today - timedelta(days=4)
    # gap at d_minus_3 -> longest run is 3 (d-6, d-5, d-4)
    d_minus_2 = today - timedelta(days=2)
    d_minus_1 = today - timedelta(days=1)
    # today has NO logs -> logging_streak_days counts ending at yesterday = 2

    # Historical goals:
    # From d-6: strict carbs 40g, protein 100g, calories 2000, fat 60, fiber 20, sugar 30, sodium 2000
    assert (
        client.put(
            "/api/goals",
            json={
                "effective_from": d_minus_6.isoformat(),
                "calories_kcal": 2000,
                "protein_g": 100,
                "carbs_g": 40,
                "fat_g": 60,
                "fiber_g": 20,
                "sugar_g": 30,
                "sodium_mg": 2000,
                "carb_mode": "net",
                "exclude_fiber": True,
                "exclude_sugar_alcohols": True,
                "exclude_allulose": True,
                "exclude_fructose": False,
            },
        ).status_code
        == 200
    )
    # From d-2: protein goal raised to 150g, calories 1800
    assert (
        client.put(
            "/api/goals",
            json={
                "effective_from": d_minus_2.isoformat(),
                "calories_kcal": 1800,
                "protein_g": 150,
                "carbs_g": 40,
                "fat_g": 60,
                "fiber_g": 20,
                "sugar_g": 30,
                "sodium_mg": 2000,
            },
        ).status_code
        == 200
    )

    def _log_day(d: date, *, kcal: float, pro: float, carbs: float, fat: float, fib: float, sug: float, sod: float, sa_g: float = 0.0, iron_mg: float = 0.0, vit_c_mg: float = 0.0) -> None:
        food = _create_global_food(
            db_session,
            name=f"Meal {d.isoformat()}",
            basis_unit="serving",
            basis_amount=1.0,
            calories_kcal=kcal,
            protein_g=pro,
            carbs_g=carbs,
            fat_g=fat,
            fiber_g=fib,
            sodium_mg=sod,
            nutrients={iron: iron_mg, vit_c: vit_c_mg, sa: sa_g},
        )
        food.sugar_g = sug
        db_session.commit()
        resp = client.post(
            "/api/logs",
            json={
                "log_date": d.isoformat(),
                "meal_slot": "lunch",
                "food_id": food.id,
                "quantity": 1,
                "unit_type": "serving",
            },
        )
        assert resp.status_code == 201, resp.text

    # 5 logged days (d-6, d-5, d-4, d-2, d-1). First half: 2 days; second half: 3 days.
    # Day 1 (d-6): hits everything under old goal (2000 kcal, 100 P). Net carbs = 60 - 20 - 10 = 30 <= 42.
    _log_day(d_minus_6, kcal=1900, pro=100, carbs=60, fat=50, fib=20, sug=20, sod=1500, sa_g=10, iron_mg=18, vit_c_mg=45)
    # Day 2 (d-5): fails protein (80 < 90), fails calories (2200 > 2100), fails sugar (40 > 30), fails sodium (2500 > 2000), fails fat (70 > 63), fails fiber (10 < 18), fails net carbs (55 - 10 = 45 > 42).
    _log_day(d_minus_5, kcal=2200, pro=80, carbs=55, fat=70, fib=10, sug=40, sod=2500, sa_g=0, iron_mg=9, vit_c_mg=45)
    # Day 3 (d-4): hits all under old goal.
    _log_day(d_minus_4, kcal=1950, pro=100, carbs=50, fat=55, fib=22, sug=25, sod=1800, sa_g=5, iron_mg=18, vit_c_mg=90)
    # Day 4 (d-2): under NEW goal (1800 kcal, 150 P) -> pro 120 < 135 (FAIL), kcal 1750 (PASS), others PASS.
    _log_day(d_minus_2, kcal=1750, pro=120, carbs=50, fat=55, fib=22, sug=25, sod=1800, sa_g=0, iron_mg=18, vit_c_mg=90)
    # Day 5 (d-1): under NEW goal (1800 kcal, 150 P) -> pro 150 (PASS), kcal 1800 (PASS), others PASS.
    _log_day(d_minus_1, kcal=1800, pro=150, carbs=50, fat=55, fib=22, sug=25, sod=1800, sa_g=0, iron_mg=18, vit_c_mg=90)

    stats_resp = client.get("/api/logs/stats?days=14")
    assert stats_resp.status_code == 200, stats_resp.text
    s = stats_resp.json()

    assert s["logged_days"] == 5
    assert s["carb_mode"] == "net"
    assert s["logging_streak_days"] == 2  # yesterday & d-2
    assert s["longest_streak_days"] == 3  # d-6, d-5, d-4

    daily_by_date = {p["date"]: p for p in s["daily"]}
    d1 = daily_by_date[d_minus_6.isoformat()]
    assert d1["goal_calories_kcal"] == pytest.approx(2000.0)
    assert d1["goal_protein_g"] == pytest.approx(100.0)
    assert d1["goals_met_count"] == 7
    assert d1["overall_score_pct"] == pytest.approx(100.0)
    assert d1["net_carbs_g"] == pytest.approx(30.0)

    d2 = daily_by_date[d_minus_5.isoformat()]
    assert d2["goals_met_count"] == 0
    assert d2["met_calories"] is False
    assert d2["met_protein"] is False
    assert d2["met_carbs"] is False
    assert d2["met_fat"] is False
    assert d2["met_fiber"] is False
    assert d2["met_sugar"] is False
    assert d2["met_sodium"] is False

    d4 = daily_by_date[d_minus_2.isoformat()]
    assert d4["goal_calories_kcal"] == pytest.approx(1800.0)
    assert d4["goal_protein_g"] == pytest.approx(150.0)
    assert d4["met_protein"] is False  # 120 < 0.9 * 150
    assert d4["met_calories"] is True  # 1750 in [1530, 1890]

    d5 = daily_by_date[d_minus_1.isoformat()]
    assert d5["goals_met_count"] == 7

    kpis = {k["key"]: k for k in s["kpis"]}
    assert kpis["carbs"]["label"] == "Net Carbs"
    assert kpis["protein"]["days_met"] == 3  # d1, d3, d5
    assert kpis["protein"]["current_streak"] == 1  # only d5
    assert kpis["calories"]["days_met"] == 4  # d1, d3, d4, d5
    assert kpis["calories"]["current_streak"] == 3  # d3, d4, d5

    # Protein trend: 1st half (d1, d2) avg = 90; 2nd half (d3, d4, d5) avg = 123.333... -> +37.0%
    assert kpis["protein"]["trend_pct"] == pytest.approx(37.0, abs=0.1)

    # Micronutrient averages:
    # Iron: (18 + 9 + 18 + 18 + 18) / 5 = 16.2 mg (90.0% DV), 4 days >= 14.4
    # Vitamin C: (45 + 45 + 90 + 90 + 90) / 5 = 72.0 mg (80.0% DV), 3 days >= 72
    micros = s["micronutrient_averages"]
    assert [m["key"] for m in micros] == ["vitamin_c", "iron"]  # sorted asc by avg_percent_dv
    assert micros[0]["avg_daily_amount"] == pytest.approx(72.0)
    assert micros[0]["avg_percent_dv"] == pytest.approx(80.0)
    assert micros[0]["days_hit_80pct"] == 3
    assert micros[1]["avg_daily_amount"] == pytest.approx(16.2)
    assert micros[1]["avg_percent_dv"] == pytest.approx(90.0)
    assert micros[1]["days_hit_80pct"] == 4

    # Summary includes sugar_g and sodium_mg.
    summary = client.get("/api/logs/summary?days=14").json()
    assert summary[0]["sugar_g"] == pytest.approx(20.0)
    assert summary[0]["sodium_mg"] == pytest.approx(1500.0)

    # Multi-user isolation: Bob sees zero logged days.
    r_b = client.post(
        "/api/auth/register",
        json={"email": "bob_stats@example.com", "display_name": "Bob", "password": "password123"},
    )
    assert r_b.status_code == 201
    bob_stats = client.get("/api/logs/stats?days=14").json()
    assert bob_stats["logged_days"] == 0
    assert bob_stats["daily"] == []


def test_recipe_auto_heals_orphaned_portion_ids_on_get_and_put(
    auth_client, db_session: Session
) -> None:
    client = auth_client()

    eggs = _create_global_food(
        db_session,
        name="Eggs, whole",
        calories_kcal=143.0,
        protein_g=12.6,
        carbs_g=0.7,
        fat_g=9.5,
        portions=[{"label": "1 large", "gram_weight": 50.0, "is_default": True}],
    )
    cheese = _create_global_food(
        db_session,
        name="Cheddar Cheese",
        calories_kcal=403.0,
        protein_g=25.0,
        carbs_g=1.3,
        fat_g=33.0,
        portions=[{"label": "1 slice (28g)", "gram_weight": 28.0, "is_default": True}],
    )

    egg_portion_id = eggs.portions[0].id
    cheese_portion_id = cheese.portions[0].id

    # Create recipe with 3 large eggs (150g) + 2 slices cheese (56g)
    create_resp = client.post(
        "/api/recipes",
        json={
            "name": "Cheesy Eggs",
            "servings_yield": 1,
            "ingredients": [
                {
                    "ingredient_food_id": eggs.id,
                    "quantity": 3,
                    "unit_type": "portion",
                    "portion_id": egg_portion_id,
                },
                {
                    "ingredient_food_id": cheese.id,
                    "quantity": 2,
                    "unit_type": "portion",
                    "portion_id": cheese_portion_id,
                },
            ],
        },
    )
    assert create_resp.status_code == 201, create_resp.text
    created = create_resp.json()
    orig_kcal = created["total_macros"]["calories_kcal"]
    assert orig_kcal == pytest.approx(1.5 * 143.0 + 0.56 * 403.0)

    # New recipe with explicit portion_id=None must still return 400.
    bad_create = client.post(
        "/api/recipes",
        json={
            "name": "Broken New Recipe",
            "servings_yield": 1,
            "ingredients": [
                {
                    "ingredient_food_id": eggs.id,
                    "quantity": 2,
                    "unit_type": "portion",
                    "portion_id": None,
                }
            ],
        },
    )
    assert bad_create.status_code == 400

    # Simulate USDA re-import deleting & recreating FoodPortion rows (ON DELETE SET NULL).
    db_session.delete(eggs.portions[0])
    db_session.delete(cheese.portions[0])
    db_session.flush()

    new_egg_portion = FoodPortion(
        food_id=eggs.id, label="1 large", gram_weight=50.0, is_default=True
    )
    new_cheese_portion = FoodPortion(
        food_id=cheese.id, label="1 cup shredded", gram_weight=113.0, is_default=False
    )
    db_session.add_all([new_egg_portion, new_cheese_portion])
    db_session.commit()
    db_session.refresh(new_egg_portion)
    db_session.refresh(new_cheese_portion)
    db_session.expire_all()

    # GET auto-heals matching eggs portion and converts unmatched cheese portion to grams.
    get_resp = client.get(f"/api/recipes/{created['id']}")
    assert get_resp.status_code == 200, get_resp.text
    ings_by_food = {i["ingredient_food_id"]: i for i in get_resp.json()["ingredients"]}

    healed_egg = ings_by_food[eggs.id]
    assert healed_egg["unit_type"] == "portion"
    assert healed_egg["portion_id"] == new_egg_portion.id
    assert healed_egg["unit_label"] == "3 × 1 large"

    healed_cheese = ings_by_food[cheese.id]
    assert healed_cheese["unit_type"] == "g"
    assert healed_cheese["quantity"] == pytest.approx(56.0)
    assert healed_cheese["portion_id"] is None
    assert healed_cheese["unit_label"] == "56 g"

    # PUT succeeds even when client submits orphaned { unit_type: "portion", portion_id: None }.
    put_resp = client.put(
        f"/api/recipes/{created['id']}",
        json={
            "name": "Cheesy Eggs Updated",
            "servings_yield": 1,
            "ingredients": [
                {
                    "ingredient_food_id": eggs.id,
                    "quantity": 3,
                    "unit_type": "portion",
                    "portion_id": None,
                },
                {
                    "ingredient_food_id": cheese.id,
                    "quantity": 2,
                    "unit_type": "portion",
                    "portion_id": None,
                },
            ],
        },
    )
    assert put_resp.status_code == 200, put_resp.text
    updated = put_resp.json()
    assert updated["name"] == "Cheesy Eggs Updated"
    assert updated["total_macros"]["calories_kcal"] == pytest.approx(orig_kcal)
    upd_ings = {i["ingredient_food_id"]: i for i in updated["ingredients"]}
    assert upd_ings[eggs.id]["portion_id"] == new_egg_portion.id
    assert upd_ings[cheese.id]["unit_type"] == "g"
    assert upd_ings[cheese.id]["quantity"] == pytest.approx(56.0)
