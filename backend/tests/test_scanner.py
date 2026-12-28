from __future__ import annotations

import sys
import types
from unittest.mock import MagicMock

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.config import settings
from app.database import sync_food_fts
from app.models.food import Food, FoodNutrient, FoodPortion
from app.models.user import User
from app.services.barcode import normalize_barcode_candidates
from app.services.gemini_label import MAX_IMAGE_BYTES
from app.services.nutrients import seed_canonical_nutrients


def _create_global_off_food(db_session: Session, barcode: str, name: str) -> Food:
    food = Food(
        owner_user_id=None,
        source="open_food_facts",
        name=name,
        brand="Global Brand",
        barcode=barcode,
        basis_unit="g",
        basis_amount=100.0,
        serving_size_g=30.0,
        serving_description="30 g",
        calories_kcal=120.0,
        protein_g=4.0,
        carbs_g=20.0,
        fat_g=3.0,
        sodium_mg=150.0,
        is_archived=False,
    )
    db_session.add(food)
    db_session.flush()
    db_session.add(
        FoodPortion(
            food_id=food.id,
            label="30 g",
            gram_weight=30.0,
            serving_multiplier=1.0,
            is_default=True,
        )
    )
    sync_food_fts(db_session, food)
    db_session.commit()
    return food


def test_normalize_barcode_candidates() -> None:
    assert normalize_barcode_candidates("0-12345-67890-5") == [
        "012345678905",
        "0012345678905",
    ]
    assert normalize_barcode_candidates("0012345 678905") == [
        "0012345678905",
        "012345678905",
    ]
    assert normalize_barcode_candidates("4006381333931") == ["4006381333931"]
    assert normalize_barcode_candidates("96385074") == ["96385074"]
    assert normalize_barcode_candidates("10012345678902") == ["10012345678902"]
    assert normalize_barcode_candidates("1234") == []
    assert normalize_barcode_candidates("123456789") == []
    assert normalize_barcode_candidates("not-a-barcode") == []


def test_barcode_requires_auth(client: TestClient) -> None:
    response = client.get("/api/scanner/barcode/012345678905")
    assert response.status_code == 401


def test_barcode_invalid_returns_400(auth_client, monkeypatch: pytest.MonkeyPatch) -> None:
    client = auth_client()

    def fail_if_called(*_args, **_kwargs):
        raise AssertionError("Open Food Facts must not be called for invalid barcodes")

    monkeypatch.setattr("app.services.barcode.httpx.get", fail_if_called)

    assert client.get("/api/scanner/barcode/---").status_code == 400
    assert client.get("/api/scanner/barcode/1234").status_code == 400
    assert client.get("/api/scanner/barcode/123456789").status_code == 400


def test_barcode_cache_hit_user_owned_overrides_global(
    auth_client,
    db_session: Session,
) -> None:
    client = auth_client(email="scanner@example.com")
    user = db_session.query(User).filter(User.email == "scanner@example.com").one()

    _create_global_off_food(db_session, barcode="0012345678905", name="Global Granola")

    user_food = Food(
        owner_user_id=user.id,
        source="custom",
        name="My Corrected Granola",
        brand="Homemade",
        barcode="012345678905",
        basis_unit="g",
        basis_amount=100.0,
        calories_kcal=410.0,
        protein_g=10.0,
        carbs_g=55.0,
        fat_g=16.0,
        is_archived=False,
    )
    db_session.add(user_food)
    db_session.flush()
    sync_food_fts(db_session, user_food)
    db_session.commit()

    response = client.get("/api/scanner/barcode/0012345678905")
    assert response.status_code == 200
    payload = response.json()
    assert payload["found"] is True
    assert payload["barcode"] == "0012345678905"
    assert payload["source"] == "custom"
    assert payload["food"]["name"] == "My Corrected Granola"
    assert payload["food"]["owner_user_id"] == user.id


def test_barcode_off_v2_fetch_conversion_portions_and_caching(
    auth_client,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seed_canonical_nutrients(db_session)
    client = auth_client(email="off@example.com")

    off_payload = {
        "status": 1,
        "product": {
            "code": "0012345678905",
            "product_name": "Crunchy Oat Bar",
            "brands": "NorthTrail",
            "categories_tags": ["en:snacks", "en:cereal-bars"],
            "serving_quantity": "40",
            "serving_size": "1 bar (40 g)",
            "product_quantity": "240",
            "nutriments": {
                "energy-kcal_100g": 450,
                "proteins_100g": 8.5,
                "carbohydrates_100g": 62.0,
                "fat_100g": 18.0,
                "fiber_100g": 6.0,
                "sugars_100g": 14.0,
                "added-sugars_100g": 10.0,
                "saturated-fat_100g": 4.5,
                "trans-fat_100g": 0.0,
                "cholesterol_100g": 0.015,
                "sodium_100g": 0.32,
                "sodium_unit": "mg",
                "calcium_100g": 0.13,
                "calcium_unit": "mg",
                "iron_100g": 0.0036,
                "iron_unit": "mg",
                "vitamin-d_100g": 0.000004,
                "vitamin-d_unit": "ug",
            },
        },
    }

    calls: list[tuple[str, dict[str, str] | None]] = []

    def fake_get(url: str, headers: dict[str, str] | None = None, timeout: float = 10.0):
        calls.append((url, headers))
        request = httpx.Request("GET", url, headers=headers)
        return httpx.Response(200, json=off_payload, request=request)

    monkeypatch.setattr("app.services.barcode.httpx.get", fake_get)

    first = client.get("/api/scanner/barcode/012345678905")
    assert first.status_code == 200
    body = first.json()
    assert body["found"] is True
    assert body["source"] == "open_food_facts"
    assert len(calls) == 1
    assert calls[0][1] is not None
    assert calls[0][1]["User-Agent"] == settings.OFF_USER_AGENT

    food = body["food"]
    assert food["owner_user_id"] is None
    assert food["name"] == "Crunchy Oat Bar"
    assert food["brand"] == "NorthTrail"
    assert food["category"] == "Snacks"
    assert food["basis_unit"] == "g"
    assert food["basis_amount"] == 100.0
    assert food["calories_kcal"] == 450.0
    assert food["protein_g"] == 8.5
    assert food["carbs_g"] == 62.0
    assert food["fat_g"] == 18.0
    assert food["fiber_g"] == 6.0
    assert food["sugar_g"] == 14.0
    assert food["added_sugar_g"] == 10.0
    assert food["saturated_fat_g"] == 4.5
    assert food["cholesterol_mg"] == pytest.approx(15.0)
    assert food["sodium_mg"] == pytest.approx(320.0)
    assert food["serving_size_g"] == 40.0
    assert food["package_weight_g"] == 240.0
    assert food["servings_per_package"] == 6.0
    assert food["recipe_id"] is None

    portions = food["portions"]
    assert len(portions) == 2
    assert portions[0]["is_default"] is True
    assert portions[0]["gram_weight"] == 40.0
    assert portions[0]["serving_multiplier"] == 1.0
    assert portions[1]["is_default"] is False
    assert portions[1]["gram_weight"] == 240.0
    assert portions[1]["serving_multiplier"] == 6.0

    micros = {m["key"]: m for m in food["micronutrients"]}
    assert micros["calcium"]["amount"] == pytest.approx(130.0)
    assert micros["calcium"]["percent_dv"] == pytest.approx(10.0)
    assert micros["iron"]["amount"] == pytest.approx(3.6)
    assert micros["iron"]["percent_dv"] == pytest.approx(20.0)
    assert micros["vitamin_d"]["amount"] == pytest.approx(4.0)
    assert micros["vitamin_d"]["percent_dv"] == pytest.approx(20.0)

    assert db_session.query(FoodNutrient).filter_by(food_id=food["id"]).count() == 3

    # Second request must hit local cache and not issue another HTTP call.
    second = client.get("/api/scanner/barcode/012345678905")
    assert second.status_code == 200
    assert second.json()["food"]["id"] == food["id"]
    assert len(calls) == 1


def test_barcode_off_energy_kj_and_salt_fallback(
    auth_client,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = auth_client(email="kj@example.com")

    off_payload = {
        "status": 1,
        "product": {
            "code": "4006381333931",
            "product_name": "Euro Cracker",
            "quantity": "2 x 150 g",
            "serving_size": "30 g",
            "nutriments": {
                "energy_100g": 1673.6,
                "proteins_100g": 9.0,
                "carbohydrates_100g": 70.0,
                "fat_100g": 8.0,
                "salt_100g": 1.25,
            },
        },
    }

    def fake_get(url: str, headers: dict[str, str] | None = None, timeout: float = 10.0):
        request = httpx.Request("GET", url, headers=headers)
        return httpx.Response(200, json=off_payload, request=request)

    monkeypatch.setattr("app.services.barcode.httpx.get", fake_get)

    response = client.get("/api/scanner/barcode/4006381333931")
    assert response.status_code == 200
    food = response.json()["food"]
    assert food["calories_kcal"] == pytest.approx(400.0, abs=0.2)
    assert food["sodium_mg"] == pytest.approx(500.0)
    assert food["package_weight_g"] == 300.0
    assert food["serving_size_g"] == 30.0
    assert food["servings_per_package"] == 10.0


def test_barcode_cache_miss_returns_not_found(
    auth_client,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "GEMINI_API_KEY", None)
    client = auth_client(email="miss@example.com")

    def fake_get(url: str, headers: dict[str, str] | None = None, timeout: float = 10.0):
        request = httpx.Request("GET", url, headers=headers)
        return httpx.Response(404, json={"status": 0}, request=request)

    monkeypatch.setattr("app.services.barcode.httpx.get", fake_get)

    response = client.get("/api/scanner/barcode/999888777666")
    assert response.status_code == 200
    assert response.json() == {
        "found": False,
        "barcode": "999888777666",
        "gemini_enabled": False,
        "food": None,
        "source": None,
    }


def test_label_returns_503_when_gemini_unset(
    auth_client,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "GEMINI_API_KEY", None)
    client = auth_client(email="nogemini@example.com")

    response = client.post(
        "/api/scanner/label",
        files={"image": ("label.jpg", b"\xff\xd8\xff\xe0fakejpeg", "image/jpeg")},
    )
    assert response.status_code == 503
    assert "GEMINI_API_KEY" in response.json()["detail"]


def test_label_validation_rejects_bad_type_and_oversized_file(
    auth_client,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "GEMINI_API_KEY", "test-key")
    client = auth_client(email="validate@example.com")

    bad_type = client.post(
        "/api/scanner/label",
        files={"image": ("label.gif", b"GIF89a", "image/gif")},
    )
    assert bad_type.status_code == 400

    oversized = client.post(
        "/api/scanner/label",
        files={"image": ("big.png", b"x" * (MAX_IMAGE_BYTES + 1), "image/png")},
    )
    assert oversized.status_code == 413


def test_label_extraction_converts_percent_dv_and_warns_on_mismatch(
    auth_client,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "GEMINI_API_KEY", "test-gemini-key")
    monkeypatch.setattr(settings, "GEMINI_MODEL", "gemini-2.5-flash")
    client = auth_client(email="label@example.com")

    fake_json = """
    {
      "name": "Greek Yogurt",
      "brand": "Summit Dairy",
      "barcode": null,
      "serving_size_g": 170.0,
      "serving_description": "3/4 cup (170g)",
      "servings_per_package": 5.0,
      "package_weight_g": 850.0,
      "calories_kcal": 250.0,
      "protein_g": 18.0,
      "carbs_g": 6.0,
      "fat_g": 0.0,
      "fiber_g": 0.0,
      "sugar_g": 4.0,
      "added_sugar_g": 0.0,
      "saturated_fat_g": 0.0,
      "trans_fat_g": 0.0,
      "cholesterol_mg": 10.0,
      "sodium_mg": 65.0,
      "micronutrients": [
        {"key": "vitamin_d", "amount": null, "unit": null, "percent_dv": 15.0},
        {"key": "calcium", "amount": null, "unit": null, "percent_dv": 20.0},
        {"key": "potassium", "amount": 0.24, "unit": "g", "percent_dv": null},
        {"key": "mystery_vitamin", "amount": null, "unit": null, "percent_dv": 10.0}
      ],
      "warnings": []
    }
    """

    fake_response = types.SimpleNamespace(parsed=None, text=fake_json)
    fake_client = MagicMock()
    fake_client.models.generate_content.return_value = fake_response

    fake_genai_module = types.ModuleType("google.genai")
    fake_genai_module.Client = MagicMock(return_value=fake_client)

    fake_types_module = types.ModuleType("google.genai.types")
    fake_types_module.Part = types.SimpleNamespace(
        from_bytes=lambda *, data, mime_type: {"data_len": len(data), "mime_type": mime_type}
    )
    fake_types_module.GenerateContentConfig = lambda **kwargs: kwargs

    fake_genai_module.types = fake_types_module

    fake_google_module = types.ModuleType("google")
    fake_google_module.genai = fake_genai_module

    monkeypatch.setitem(sys.modules, "google", fake_google_module)
    monkeypatch.setitem(sys.modules, "google.genai", fake_genai_module)
    monkeypatch.setitem(sys.modules, "google.genai.types", fake_types_module)

    response = client.post(
        "/api/scanner/label",
        data={"barcode": "012345678905"},
        files={"image": ("yogurt.webp", b"RIFFfakewebp", "image/webp")},
    )
    assert response.status_code == 200
    draft = response.json()

    assert draft["name"] == "Greek Yogurt"
    assert draft["brand"] == "Summit Dairy"
    assert draft["barcode"] == "012345678905"
    assert draft["serving_size_g"] == 170.0
    assert draft["calories_kcal"] == 250.0
    assert draft["micronutrients"]["vitamin_d"] == pytest.approx(3.0)
    assert draft["micronutrients"]["calcium"] == pytest.approx(260.0)
    assert draft["micronutrients"]["potassium"] == pytest.approx(240.0)
    assert "mystery_vitamin" not in draft["micronutrients"]

    warnings_text = " ".join(draft["warnings"]).lower()
    assert "25%" in warnings_text
    assert "mystery_vitamin" in warnings_text

    fake_genai_module.Client.assert_called_once_with(api_key="test-gemini-key")
    call_kwargs = fake_client.models.generate_content.call_args.kwargs
    assert call_kwargs["model"] == "gemini-2.5-flash"
    assert call_kwargs["config"]["response_mime_type"] == "application/json"
    assert call_kwargs["config"]["temperature"] == 0.1
