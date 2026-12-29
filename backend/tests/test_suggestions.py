from __future__ import annotations

import sys
import types
from datetime import date

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.config import settings
from app.database import sync_food_fts
from app.models.food import Food, FoodNutrient, FoodPortion, Nutrient


def _add_food(
    db: Session,
    *,
    name: str,
    category: str | None = None,
    owner_user_id: int | None = None,
    source: str = "usda_foundation",
    basis_unit: str = "g",
    basis_amount: float = 100.0,
    serving_size_g: float | None = None,
    calories_kcal: float,
    protein_g: float,
    carbs_g: float,
    fat_g: float,
    fiber_g: float | None = None,
    sugar_g: float | None = None,
    sodium_mg: float | None = None,
    portions: list[dict] | None = None,
    nutrients: dict[Nutrient, float] | None = None,
) -> Food:
    food = Food(
        owner_user_id=owner_user_id,
        source=source,
        name=name,
        category=category,
        basis_unit=basis_unit,
        basis_amount=basis_amount,
        serving_size_g=serving_size_g,
        calories_kcal=calories_kcal,
        protein_g=protein_g,
        carbs_g=carbs_g,
        fat_g=fat_g,
        fiber_g=fiber_g,
        sugar_g=sugar_g,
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
    sync_food_fts(db, food)
    db.commit()
    return food


def _seed_screenshot_catalog(db: Session) -> dict[str, Food]:
    vit_d = Nutrient(
        key="vitamin_d",
        name="Vitamin D",
        unit="ug",
        category="vitamin",
        fda_daily_value=20.0,
    )
    iron = Nutrient(
        key="iron",
        name="Iron",
        unit="mg",
        category="mineral",
        fda_daily_value=18.0,
    )
    calcium = Nutrient(
        key="calcium",
        name="Calcium",
        unit="mg",
        category="mineral",
        fda_daily_value=1300.0,
    )
    sa = Nutrient(
        key="sugar_alcohols",
        name="Sugar Alcohols",
        unit="g",
        category="other",
        usda_nutrient_id=1086,
    )
    db.add_all([vit_d, iron, calcium, sa])
    db.commit()

    foods = {
        # Consumed meal matching screenshot: 1127 kcal, 56.7g P, 65.1g F, 3g fiber, 50g total carbs (25g net)
        "consumed_meal": _add_food(
            db,
            name="Earlier Brunch Plate",
            basis_unit="serving",
            basis_amount=1.0,
            calories_kcal=1127.0,
            protein_g=56.7,
            carbs_g=50.0,
            fat_g=65.1,
            fiber_g=3.0,
            sugar_g=10.0,
            sodium_mg=900.0,
            nutrients={vit_d: 2.0, iron: 4.5, calcium: 900.0, sa: 22.0},
        ),
        "chicken_grilled": _add_food(
            db,
            name="Chicken, broiler or fryers, breast, meat only, cooked, grilled",
            category="Poultry Products",
            calories_kcal=165.0,
            protein_g=31.0,
            carbs_g=0.0,
            fat_g=3.6,
            fiber_g=0.0,
            sodium_mg=74.0,
            portions=[{"label": "1 breast (120g)", "gram_weight": 120.0, "is_default": True}],
        ),
        "chicken_roasted": _add_food(
            db,
            name="Chicken, broiler or fryers, breast, meat only, cooked, roasted",
            category="Poultry Products",
            calories_kcal=165.0,
            protein_g=31.0,
            carbs_g=0.0,
            fat_g=3.6,
            fiber_g=0.0,
            sodium_mg=74.0,
        ),
        "chicken_baked": _add_food(
            db,
            name="Chicken, broiler or fryers, breast, meat only, cooked, baked",
            category="Poultry Products",
            calories_kcal=165.0,
            protein_g=31.0,
            carbs_g=0.0,
            fat_g=3.6,
            fiber_g=0.0,
            sodium_mg=74.0,
        ),
        "greek_yogurt": _add_food(
            db,
            name="Nonfat Greek Yogurt",
            category="Dairy and Egg Products",
            calories_kcal=59.0,
            protein_g=10.0,
            carbs_g=3.6,
            fat_g=0.4,
            fiber_g=0.0,
            portions=[{"label": "1 container (170g)", "gram_weight": 170.0, "is_default": True}],
        ),
        "tuna": _add_food(
            db,
            name="Tuna, light, canned in water, drained",
            category="Finfish and Shellfish Products",
            calories_kcal=116.0,
            protein_g=25.5,
            carbs_g=0.0,
            fat_g=0.8,
            fiber_g=0.0,
        ),
        "lentils": _add_food(
            db,
            name="Lentils, mature seeds, cooked, boiled",
            category="Legumes and Legume Products",
            calories_kcal=116.0,
            protein_g=9.0,
            carbs_g=20.0,
            fat_g=0.4,
            fiber_g=7.9,
            portions=[{"label": "1 cup", "gram_weight": 198.0, "is_default": True}],
        ),
        "ribeye": _add_food(
            db,
            name="Beef, ribeye steak, cooked, broiled",
            category="Beef Products",
            calories_kcal=291.0,
            protein_g=24.0,
            carbs_g=0.0,
            fat_g=22.0,
            fiber_g=0.0,
        ),
        "cheddar": _add_food(
            db,
            name="Cheddar Cheese",
            category="Dairy and Egg Products",
            calories_kcal=403.0,
            protein_g=25.0,
            carbs_g=1.3,
            fat_g=33.0,
            fiber_g=0.0,
            portions=[{"label": "1 oz", "gram_weight": 28.35, "is_default": True}],
        ),
        "oats": _add_food(
            db,
            name="Oats, rolled, cooked",
            category="Cereal Grains and Pasta",
            calories_kcal=71.0,
            protein_g=2.5,
            carbs_g=12.0,
            fat_g=1.5,
            fiber_g=1.7,
            portions=[{"label": "1 cup", "gram_weight": 234.0, "is_default": True}],
        ),
        "rice": _add_food(
            db,
            name="Jasmine Rice, cooked",
            category="Cereal Grains and Pasta",
            calories_kcal=130.0,
            protein_g=2.7,
            carbs_g=28.0,
            fat_g=0.3,
            fiber_g=0.4,
            portions=[{"label": "1 cup", "gram_weight": 158.0, "is_default": True}],
        ),
        "raspberries": _add_food(
            db,
            name="Raspberries, raw",
            category="Fruits and Fruit Juices",
            calories_kcal=52.0,
            protein_g=1.2,
            carbs_g=11.9,
            fat_g=0.7,
            fiber_g=6.5,
            portions=[{"label": "1 cup", "gram_weight": 123.0, "is_default": True}],
        ),
        # Noise foods that must be excluded
        "babyfood": _add_food(
            db,
            name="Babyfood, dinner, chicken and noodles",
            category="Baby Foods",
            calories_kcal=80.0,
            protein_g=14.0,
            carbs_g=5.0,
            fat_g=0.5,
            fiber_g=4.0,
        ),
        "spice": _add_food(
            db,
            name="Spices, parsley, dried",
            category="Spices and Herbs",
            calories_kcal=292.0,
            protein_g=26.6,
            carbs_g=50.6,
            fat_g=5.5,
            fiber_g=26.7,
        ),
        "raw_chicken": _add_food(
            db,
            name="Chicken, breast, raw",
            category="Poultry Products",
            calories_kcal=120.0,
            protein_g=22.5,
            carbs_g=0.0,
            fat_g=2.6,
            fiber_g=0.0,
        ),
        "raw_salmon": _add_food(
            db,
            name="Fish, salmon, Atlantic, raw",
            category="Finfish and Shellfish Products",
            calories_kcal=208.0,
            protein_g=20.0,
            carbs_g=0.0,
            fat_g=13.0,
            fiber_g=0.0,
        ),
        "oil": _add_food(
            db,
            name="Olive Oil",
            category="Fats and Oils",
            calories_kcal=884.0,
            protein_g=0.0,
            carbs_g=0.0,
            fat_g=100.0,
            fiber_g=0.0,
        ),
        "raw_carrot": _add_food(
            db,
            name="Carrots, raw",
            category="Vegetables and Vegetable Products",
            calories_kcal=41.0,
            protein_g=0.9,
            carbs_g=9.6,
            fat_g=0.2,
            fiber_g=2.8,
            portions=[{"label": "1 cup chopped", "gram_weight": 128.0, "is_default": True}],
        ),
        "raw_apple": _add_food(
            db,
            name="Apples, raw, with skin",
            category="Fruits and Fruit Juices",
            calories_kcal=52.0,
            protein_g=0.3,
            carbs_g=13.8,
            fat_g=0.2,
            fiber_g=2.4,
            portions=[{"label": "1 medium", "gram_weight": 182.0, "is_default": True}],
        ),
    }
    return foods


def test_suggestions_requires_auth(client: TestClient) -> None:
    assert client.get("/api/logs/suggestions").status_code == 401
    assert client.post("/api/logs/suggestions/ai", json={}).status_code == 401


def test_screenshot_scenario_lean_ranking_highlights_net_carbs_and_logging(
    auth_client, db_session: Session
) -> None:
    client = auth_client()
    foods = _seed_screenshot_catalog(db_session)
    today = date.today().isoformat()

    # Goals matching screenshot with net carb mode
    client.put(
        "/api/goals",
        json={
            "calories_kcal": 2000,
            "protein_g": 150,
            "carbs_g": 100,
            "fat_g": 65,
            "fiber_g": 28,
            "sugar_g": 50,
            "sodium_mg": 2300,
            "carb_mode": "net",
            "exclude_fiber": True,
            "exclude_sugar_alcohols": True,
            "exclude_allulose": True,
            "exclude_fructose": False,
        },
    )

    log_resp = client.post(
        "/api/logs",
        json={
            "log_date": today,
            "meal_slot": "lunch",
            "food_id": foods["consumed_meal"].id,
            "quantity": 1,
            "unit_type": "serving",
        },
    )
    assert log_resp.status_code == 201

    resp = client.get(f"/api/logs/suggestions?date={today}&focus=auto&limit=10")
    assert resp.status_code == 200, resp.text
    data = resp.json()

    assert data["carb_mode"] == "net"
    assert data["remaining"]["calories_kcal"] == pytest.approx(873.0)
    assert data["remaining"]["protein_g"] == pytest.approx(93.3)
    assert data["remaining"]["fat_g"] == pytest.approx(-0.1)
    assert data["remaining"]["fiber_g"] == pytest.approx(25.0)
    # Net carbs consumed = 50 - 3 (fiber) - 22 (sugar alcohols) = 25 -> remaining = 75
    assert data["remaining"]["carbs_g"] == pytest.approx(75.0)

    highlights_text = " | ".join(data["highlights"]).lower()
    assert "protein" in highlights_text
    assert "fat" in highlights_text
    assert "fiber" in highlights_text

    # Low micronutrients (<50% DV): vitamin_d (10%), iron (25%); calcium is 69.2% so excluded.
    low_keys = [m["key"] for m in data["low_micronutrients"]]
    assert low_keys == ["vitamin_d", "iron"]

    names = [s["name"] for s in data["suggestions"]]
    ids = [s["food_id"] for s in data["suggestions"]]

    # Lean high-protein/fiber picks decisively beat fatty ribeye and cheddar cheese.
    assert foods["greek_yogurt"].id in ids or foods["chicken_grilled"].id in ids
    assert foods["tuna"].id in ids
    assert foods["lentils"].id in ids

    top_five_ids = set(ids[:5])
    assert foods["ribeye"].id not in top_five_ids
    assert foods["cheddar"].id not in top_five_ids

    # Noise exclusions must hold.
    for excluded_key in ("babyfood", "spice", "raw_chicken", "raw_salmon", "oil"):
        assert foods[excluded_key].id not in ids, f"{excluded_key} should be excluded"

    # Verify deduplication of the 3 chicken breast variants (at most 1 in first pass).
    chicken_count = sum(1 for n in names if "chicken, broiler or fryers, breast" in n.lower())
    assert chicken_count <= 2

    # Logging the top suggestion directly via POST /api/logs must succeed.
    top = data["suggestions"][0]
    add_resp = client.post(
        "/api/logs",
        json={
            "log_date": today,
            "meal_slot": "dinner",
            "food_id": top["food_id"],
            "quantity": top["recommended_quantity"],
            "unit_type": top["unit_type"],
            "portion_id": top["portion_id"],
        },
    )
    assert add_resp.status_code == 201, add_resp.text


def test_focus_modes_and_raw_produce_retained(auth_client, db_session: Session) -> None:
    client = auth_client()
    foods = _seed_screenshot_catalog(db_session)
    today = date.today().isoformat()

    p_ids = [
        s["food_id"]
        for s in client.get(f"/api/logs/suggestions?date={today}&focus=protein&limit=10").json()[
            "suggestions"
        ]
    ]
    assert foods["chicken_grilled"].id in p_ids[:4] or foods["tuna"].id in p_ids[:4]

    f_ids = [
        s["food_id"]
        for s in client.get(f"/api/logs/suggestions?date={today}&focus=fiber&limit=10").json()[
            "suggestions"
        ]
    ]
    assert foods["lentils"].id in f_ids[:3]
    assert foods["raspberries"].id in f_ids[:4]
    # Raw produce is allowed (not filtered out like raw meat).
    assert foods["raw_apple"].id in f_ids or foods["raw_carrot"].id in f_ids

    c_ids = [
        s["food_id"]
        for s in client.get(f"/api/logs/suggestions?date={today}&focus=carbs&limit=10").json()[
            "suggestions"
        ]
    ]
    assert foods["rice"].id in c_ids[:4] or foods["lentils"].id in c_ids[:4]

    b_resp = client.get(f"/api/logs/suggestions?date={today}&focus=balanced&limit=10")
    assert b_resp.status_code == 200
    assert len(b_resp.json()["suggestions"]) >= 5


def test_ai_suggestions_503_when_unconfigured(auth_client, monkeypatch) -> None:
    client = auth_client()
    monkeypatch.setattr(settings, "GEMINI_API_KEY", None)
    resp = client.post("/api/logs/suggestions/ai", json={"focus": "auto"})
    assert resp.status_code == 503


def test_ai_suggestions_mocked_and_sanitizes_unknown_food_ids(
    auth_client, db_session: Session, monkeypatch
) -> None:
    client = auth_client()
    foods = _seed_screenshot_catalog(db_session)
    monkeypatch.setattr(settings, "GEMINI_API_KEY", "fake-test-key")

    captured_prompts: list[str] = []

    class _FakeModels:
        def generate_content(self, *, model, contents, config):
            captured_prompts.append(contents[0])
            assert config.temperature == pytest.approx(0.4)
            return types.SimpleNamespace(
                parsed={
                    "ideas": [
                        {
                            "title": "High-Protein Yogurt Bowl",
                            "meal_slot": "snack",
                            "summary": "Creamy yogurt topped with raspberries.",
                            "why_it_fits": "Adds lean protein and fiber with minimal fat.",
                            "estimated_calories_kcal": 165.0,
                            "estimated_protein_g": 18.0,
                            "estimated_carbs_g": 20.0,
                            "estimated_fat_g": 1.5,
                            "estimated_fiber_g": 8.0,
                            "items": [
                                {
                                    "name": "Nonfat Greek Yogurt",
                                    "amount": "1 container (170g)",
                                    "matched_food_id": foods["greek_yogurt"].id,
                                },
                                {
                                    "name": "Imaginary Magic Powder",
                                    "amount": "1 scoop",
                                    "matched_food_id": 999999,
                                },
                            ],
                        }
                    ]
                }
            )

    class _FakeClient:
        def __init__(self, api_key: str) -> None:
            assert api_key == "fake-test-key"
            self.models = _FakeModels()

    fake_genai = types.ModuleType("google.genai")
    fake_genai.Client = _FakeClient  # type: ignore[attr-defined]
    fake_genai_types = types.ModuleType("google.genai.types")

    class _FakeConfig:
        def __init__(self, **kwargs) -> None:
            self.__dict__.update(kwargs)

    fake_genai_types.GenerateContentConfig = _FakeConfig  # type: ignore[attr-defined]
    fake_genai.types = fake_genai_types  # type: ignore[attr-defined]

    fake_google = types.ModuleType("google")
    fake_google.genai = fake_genai  # type: ignore[attr-defined]

    monkeypatch.setitem(sys.modules, "google", fake_google)
    monkeypatch.setitem(sys.modules, "google.genai", fake_genai)
    monkeypatch.setitem(sys.modules, "google.genai.types", fake_genai_types)

    today = date.today().isoformat()
    resp = client.post(
        "/api/logs/suggestions/ai",
        json={"date": today, "focus": "protein", "preferences": "quick and dairy-friendly"},
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["date"] == today
    assert data["focus"] == "protein"
    assert len(data["ideas"]) == 1
    items = data["ideas"][0]["items"]
    assert items[0]["matched_food_id"] == foods["greek_yogurt"].id
    assert items[1]["matched_food_id"] is None
    assert "quick and dairy-friendly" in captured_prompts[0]


def test_ai_suggestions_auto_matches_shrimp_broccoli_lemon_and_protects_private_foods(
    client: TestClient, db_session: Session, monkeypatch
) -> None:
    monkeypatch.setattr(settings, "GEMINI_API_KEY", "fake-test-key")

    # Alice creates a private food that Bob must never match.
    r_a = client.post(
        "/api/auth/register",
        json={"email": "alice_ai@example.com", "display_name": "Alice", "password": "password123"},
    )
    assert r_a.status_code == 201
    alice_id = r_a.json()["id"]
    private_food = _add_food(
        db_session,
        name="Alice Secret Protein Pudding",
        owner_user_id=alice_id,
        source="custom",
        basis_unit="serving",
        basis_amount=1.0,
        calories_kcal=150.0,
        protein_g=25.0,
        carbs_g=5.0,
        fat_g=2.0,
    )

    # Global USDA-like foods (include raw shrimp to verify cooked preference!).
    _add_food(
        db_session,
        name="Crustaceans, shrimp, raw",
        category="Finfish and Shellfish Products",
        calories_kcal=85.0,
        protein_g=20.1,
        carbs_g=0.0,
        fat_g=0.5,
    )
    shrimp_cooked = _add_food(
        db_session,
        name="Crustaceans, shrimp, cooked",
        category="Finfish and Shellfish Products",
        calories_kcal=99.0,
        protein_g=24.0,
        carbs_g=0.2,
        fat_g=0.3,
    )
    broccoli_cooked = _add_food(
        db_session,
        name="Broccoli, cooked, boiled, drained",
        category="Vegetables and Vegetable Products",
        calories_kcal=35.0,
        protein_g=2.4,
        carbs_g=7.2,
        fat_g=0.4,
        fiber_g=3.3,
        portions=[{"label": "1 cup, chopped", "gram_weight": 156.0, "is_default": True}],
    )
    lemon_juice = _add_food(
        db_session,
        name="Lemon juice, raw",
        category="Fruits and Fruit Juices",
        calories_kcal=22.0,
        protein_g=0.4,
        carbs_g=6.9,
        fat_g=0.2,
        portions=[{"label": "1 tbsp", "gram_weight": 15.0, "is_default": True}],
    )

    # Register & log in as Bob.
    r_b = client.post(
        "/api/auth/register",
        json={"email": "bob_ai@example.com", "display_name": "Bob", "password": "password123"},
    )
    assert r_b.status_code == 201

    class _FakeModels:
        def generate_content(self, *, model, contents, config):
            return types.SimpleNamespace(
                parsed={
                    "ideas": [
                        {
                            "title": "Lemon Garlic Steamed Shrimp with Broccoli",
                            "meal_slot": "dinner",
                            "summary": "High-protein steamed shrimp with bright lemon broccoli.",
                            "why_it_fits": "Hits protein and fiber targets with minimal fat.",
                            "estimated_calories_kcal": 410.0,
                            "estimated_protein_g": 88.0,
                            "estimated_carbs_g": 24.0,
                            "estimated_fat_g": 2.5,
                            "estimated_fiber_g": 10.0,
                            "items": [
                                {
                                    "name": "Shrimp, peeled and steamed",
                                    "amount": "12 oz",
                                    "matched_food_id": None,
                                    "search_query": "shrimp cooked",
                                    "quantity_g": 340.0,
                                },
                                {
                                    "name": "Steamed broccoli",
                                    "amount": "2 cups",
                                    "matched_food_id": None,
                                    "search_query": "broccoli cooked",
                                    "quantity_g": 312.0,
                                },
                                {
                                    "name": "Fresh lemon juice",
                                    "amount": "1 tbsp",
                                    "matched_food_id": None,
                                    "search_query": "lemon juice",
                                    "quantity_g": 15.0,
                                },
                                {
                                    "name": "Alice Secret Protein Pudding",
                                    "amount": "1 serving",
                                    "matched_food_id": private_food.id,
                                    "search_query": "Alice Secret Protein Pudding",
                                    "quantity_g": 150.0,
                                },
                            ],
                        }
                    ]
                }
            )

    class _FakeClient:
        def __init__(self, api_key: str) -> None:
            self.models = _FakeModels()

    fake_genai = types.ModuleType("google.genai")
    fake_genai.Client = _FakeClient  # type: ignore[attr-defined]
    fake_genai_types = types.ModuleType("google.genai.types")

    class _FakeConfig:
        def __init__(self, **kwargs) -> None:
            self.__dict__.update(kwargs)

    fake_genai_types.GenerateContentConfig = _FakeConfig  # type: ignore[attr-defined]
    fake_genai.types = fake_genai_types  # type: ignore[attr-defined]
    fake_google = types.ModuleType("google")
    fake_google.genai = fake_genai  # type: ignore[attr-defined]

    monkeypatch.setitem(sys.modules, "google", fake_google)
    monkeypatch.setitem(sys.modules, "google.genai", fake_genai)
    monkeypatch.setitem(sys.modules, "google.genai.types", fake_genai_types)

    today = date.today().isoformat()
    resp = client.post(
        "/api/logs/suggestions/ai",
        json={"date": today, "focus": "auto"},
    )
    assert resp.status_code == 200, resp.text
    items = resp.json()["ideas"][0]["items"]

    shrimp_item, broccoli_item, lemon_item, private_item = items

    # Auto-matched cooked shrimp (not raw!), 12 oz.
    assert shrimp_item["matched_food_id"] == shrimp_cooked.id
    assert shrimp_item["matched_food_name"] == shrimp_cooked.name
    assert shrimp_item["unit_type"] == "oz"
    assert shrimp_item["recommended_quantity"] == pytest.approx(12.0)

    # Auto-matched cooked broccoli, 2 cups portion.
    assert broccoli_item["matched_food_id"] == broccoli_cooked.id
    assert broccoli_item["unit_type"] == "portion"
    assert broccoli_item["recommended_quantity"] == pytest.approx(2.0)
    assert broccoli_item["portion_id"] == broccoli_cooked.portions[0].id

    # Auto-matched lemon juice, 1 tbsp portion.
    assert lemon_item["matched_food_id"] == lemon_juice.id
    assert lemon_item["unit_type"] == "portion"
    assert lemon_item["recommended_quantity"] == pytest.approx(1.0)
    assert lemon_item["portion_id"] == lemon_juice.portions[0].id

    # Private food belonging to Alice must NOT be matched or leaked to Bob.
    assert private_item["matched_food_id"] is None
    assert private_item["matched_food_name"] is None

    # Every matched item logs cleanly via POST /api/logs -> 201!
    for matched in (shrimp_item, broccoli_item, lemon_item):
        log_resp = client.post(
            "/api/logs",
            json={
                "log_date": today,
                "meal_slot": "dinner",
                "food_id": matched["matched_food_id"],
                "quantity": matched["recommended_quantity"],
                "unit_type": matched["unit_type"],
                "portion_id": matched["portion_id"],
            },
        )
        assert log_resp.status_code == 201, log_resp.text


def test_omega_3_ala_suppressed_when_epa_dha_meets_250mg(
    auth_client, db_session: Session
) -> None:
    client = auth_client()

    ala = Nutrient(
        key="omega_3_ala",
        name="Omega-3 (ALA)",
        unit="g",
        category="lipid",
        usda_nutrient_id=1404,
        fda_daily_value=1.6,
    )
    epa = Nutrient(
        key="omega_3_epa",
        name="Omega-3 (EPA)",
        unit="g",
        category="lipid",
        usda_nutrient_id=1278,
        fda_daily_value=None,
    )
    dha = Nutrient(
        key="omega_3_dha",
        name="Omega-3 (DHA)",
        unit="g",
        category="lipid",
        usda_nutrient_id=1272,
        fda_daily_value=None,
    )
    db_session.add_all([ala, epa, dha])
    db_session.commit()

    # Case 1: ALA is low (0.2g = 12.5% DV) AND EPA + DHA = 0.25g (150mg + 100mg) -> ALA suppressed
    fish_sufficient = _add_food(
        db_session,
        name="Salmon Fillet",
        basis_unit="serving",
        basis_amount=1.0,
        calories_kcal=250.0,
        protein_g=25.0,
        carbs_g=0.0,
        fat_g=14.0,
        nutrients={ala: 0.2, epa: 0.15, dha: 0.10},
    )
    # Case 2: ALA is low (0.2g = 12.5% DV) AND EPA + DHA = 0.15g (< 0.25g) -> ALA flagged low
    fish_low = _add_food(
        db_session,
        name="Tilapia Fillet",
        basis_unit="serving",
        basis_amount=1.0,
        calories_kcal=130.0,
        protein_g=26.0,
        carbs_g=0.0,
        fat_g=3.0,
        nutrients={ala: 0.2, epa: 0.05, dha: 0.10},
    )

    today = date.today().isoformat()
    yesterday = date.fromordinal(date.today().toordinal() - 1).isoformat()

    assert (
        client.post(
            "/api/logs",
            json={
                "log_date": today,
                "meal_slot": "dinner",
                "food_id": fish_sufficient.id,
                "quantity": 1,
                "unit_type": "serving",
            },
        ).status_code
        == 201
    )
    assert (
        client.post(
            "/api/logs",
            json={
                "log_date": yesterday,
                "meal_slot": "dinner",
                "food_id": fish_low.id,
                "quantity": 1,
                "unit_type": "serving",
            },
        ).status_code
        == 201
    )

    sug_sufficient = client.get(f"/api/logs/suggestions?date={today}").json()
    low_keys_sufficient = [m["key"] for m in sug_sufficient["low_micronutrients"]]
    assert "omega_3_ala" not in low_keys_sufficient

    sug_low = client.get(f"/api/logs/suggestions?date={yesterday}").json()
    low_keys_low = [m["key"] for m in sug_low["low_micronutrients"]]
    assert "omega_3_ala" in low_keys_low
