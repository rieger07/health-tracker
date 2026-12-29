from __future__ import annotations

from datetime import date

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.food import Food, FoodNutrient, Nutrient
from app.services.nutrients import (
    dv_to_amount,
    get_effective_daily_value,
    seed_canonical_nutrients,
)


def _seed_nutrient_food(db: Session) -> Food:
    seed_canonical_nutrients(db)
    nutrients = {n.key: n for n in db.scalars(select(Nutrient)).all()}

    food = Food(
        owner_user_id=None,
        source="custom",
        name="Multi Test Meal",
        basis_unit="serving",
        basis_amount=1.0,
        calories_kcal=400.0,
        protein_g=25.0,
        carbs_g=40.0,
        fat_g=12.0,
    )
    db.add(food)
    db.flush()

    amounts = {
        "iron": 8.0,
        "magnesium": 310.0,
        "potassium": 2600.0,
        "calcium": 1000.0,
        "vitamin_a": 700.0,
        "vitamin_c": 75.0,
        "vitamin_d": 15.0,
        "vitamin_b6": 1.5,
        "zinc": 8.0,
        "omega_3_ala": 1.1,
    }
    for key, amt in amounts.items():
        n = nutrients[key]
        db.add(FoodNutrient(food_id=food.id, nutrient_id=n.id, amount_per_basis=amt))

    db.commit()
    db.refresh(food)
    return food


def test_fda_label_dv_untouched_and_effective_dv_brackets(db_session: Session) -> None:
    seed_canonical_nutrients(db_session)
    nutrients = {n.key: n for n in db_session.scalars(select(Nutrient)).all()}

    # FDA label DV conversion must remain fixed at 18mg iron.
    assert dv_to_amount("iron", 100) == (18.0, "mg")

    # unspecified -> FDA Daily Values
    assert get_effective_daily_value(nutrients["iron"], "unspecified", None) == pytest.approx(18.0)
    assert get_effective_daily_value(nutrients["magnesium"], "unspecified", None) == pytest.approx(420.0)
    assert get_effective_daily_value(nutrients["potassium"], "unspecified", None) == pytest.approx(4700.0)

    # male age 35
    assert get_effective_daily_value(nutrients["iron"], "male", 35) == pytest.approx(8.0)
    assert get_effective_daily_value(nutrients["magnesium"], "male", 35) == pytest.approx(420.0)
    assert get_effective_daily_value(nutrients["potassium"], "male", 35) == pytest.approx(3400.0)
    assert get_effective_daily_value(nutrients["calcium"], "male", 35) == pytest.approx(1000.0)
    assert get_effective_daily_value(nutrients["vitamin_d"], "male", 35) == pytest.approx(15.0)
    assert get_effective_daily_value(nutrients["zinc"], "male", 35) == pytest.approx(11.0)
    assert get_effective_daily_value(nutrients["omega_3_ala"], "male", 35) == pytest.approx(1.6)

    # female age 30
    assert get_effective_daily_value(nutrients["iron"], "female", 30) == pytest.approx(18.0)
    assert get_effective_daily_value(nutrients["magnesium"], "female", 30) == pytest.approx(310.0)
    assert get_effective_daily_value(nutrients["potassium"], "female", 30) == pytest.approx(2600.0)
    assert get_effective_daily_value(nutrients["vitamin_a"], "female", 30) == pytest.approx(700.0)
    assert get_effective_daily_value(nutrients["vitamin_c"], "female", 30) == pytest.approx(75.0)
    assert get_effective_daily_value(nutrients["zinc"], "female", 30) == pytest.approx(8.0)
    assert get_effective_daily_value(nutrients["omega_3_ala"], "female", 30) == pytest.approx(1.1)

    # female age 55
    assert get_effective_daily_value(nutrients["iron"], "female", 55) == pytest.approx(8.0)
    assert get_effective_daily_value(nutrients["calcium"], "female", 55) == pytest.approx(1200.0)
    assert get_effective_daily_value(nutrients["vitamin_b6"], "female", 55) == pytest.approx(1.5)

    # male age 75
    assert get_effective_daily_value(nutrients["vitamin_d"], "male", 75) == pytest.approx(20.0)
    assert get_effective_daily_value(nutrients["calcium"], "male", 75) == pytest.approx(1200.0)


def test_diary_stats_suggestions_and_supplements_reflect_nih_dri(
    auth_client, db_session: Session
) -> None:
    client = auth_client()
    food = _seed_nutrient_food(db_session)
    today = date.today()
    t_str = today.isoformat()

    assert (
        client.post(
            "/api/logs",
            json={
                "log_date": t_str,
                "meal_slot": "lunch",
                "food_id": food.id,
                "quantity": 1,
                "unit_type": "serving",
            },
        ).status_code
        == 201
    )

    # 1. Default (unspecified sex) -> FDA Daily Values
    diary_fda = client.get(f"/api/logs?date={t_str}").json()
    assert diary_fda["dri_basis"] == "fda_dv"
    assert diary_fda["dri_label"] == "FDA Daily Values"
    m_fda = {m["key"]: m for m in diary_fda["micronutrients"]}
    assert m_fda["iron"]["fda_daily_value"] == pytest.approx(18.0)
    assert m_fda["potassium"]["fda_daily_value"] == pytest.approx(4700.0)

    # 2. Switch profile to male, age 35 -> NIH DRI (Male, 35)
    assert (
        client.put(
            "/api/profile/body",
            json={"sex": "male", "birth_year": today.year - 35},
        ).status_code
        == 200
    )

    diary_male = client.get(f"/api/logs?date={t_str}").json()
    assert diary_male["dri_basis"] == "nih_dri"
    assert diary_male["dri_label"] == "NIH DRI (Male, 35)"
    m_male = {m["key"]: m for m in diary_male["micronutrients"]}
    assert m_male["iron"]["fda_daily_value"] == pytest.approx(8.0)
    assert m_male["iron"]["percent_dv"] == pytest.approx(100.0)
    assert m_male["potassium"]["fda_daily_value"] == pytest.approx(3400.0)
    assert m_male["zinc"]["fda_daily_value"] == pytest.approx(11.0)
    assert m_male["omega_3_ala"]["fda_daily_value"] == pytest.approx(1.6)

    stats_male = client.get("/api/logs/stats?days=7").json()
    assert stats_male["dri_basis"] == "nih_dri"
    assert stats_male["dri_label"] == "NIH DRI (Male, 35)"
    sm_male = {m["key"]: m for m in stats_male["micronutrient_averages"]}
    assert sm_male["iron"]["fda_daily_value"] == pytest.approx(8.0)
    assert sm_male["iron"]["avg_percent_dv"] == pytest.approx(100.0)
    assert sm_male["iron"]["days_hit_80pct"] == 1

    # Balance Your Day suggestions inherit NIH DRI (iron 100% DV is NOT low for male 35!).
    sug_male = client.get(f"/api/logs/suggestions?date={t_str}").json()
    low_keys_male = [m["key"] for m in sug_male["low_micronutrients"]]
    assert "iron" not in low_keys_male

    # Supplement stack reflects personalized % DV (iron 8mg = 100% DV for male 35)
    stack_item = client.post(
        "/api/supplements/stack",
        json={"food_id": food.id, "quantity": 1, "unit_type": "serving"},
    ).json()
    assert any("100% DV" in label for label in stack_item["top_nutrients"])

    # 3. Switch profile to female, age 30 -> iron DV jumps back to 18mg (44.4% DV < 50% -> low!)
    assert (
        client.put(
            "/api/profile/body",
            json={"sex": "female", "birth_year": today.year - 30},
        ).status_code
        == 200
    )

    diary_fem = client.get(f"/api/logs?date={t_str}").json()
    assert diary_fem["dri_basis"] == "nih_dri"
    assert diary_fem["dri_label"] == "NIH DRI (Female, 30)"
    m_fem = {m["key"]: m for m in diary_fem["micronutrients"]}
    assert m_fem["iron"]["fda_daily_value"] == pytest.approx(18.0)
    assert m_fem["iron"]["percent_dv"] == pytest.approx(44.4)
    assert m_fem["magnesium"]["fda_daily_value"] == pytest.approx(310.0)
    assert m_fem["magnesium"]["percent_dv"] == pytest.approx(100.0)
    assert m_fem["potassium"]["fda_daily_value"] == pytest.approx(2600.0)
    assert m_fem["potassium"]["percent_dv"] == pytest.approx(100.0)

    sug_fem = client.get(f"/api/logs/suggestions?date={t_str}").json()
    low_keys_fem = [m["key"] for m in sug_fem["low_micronutrients"]]
    assert "iron" in low_keys_fem
