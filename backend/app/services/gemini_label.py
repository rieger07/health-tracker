from __future__ import annotations

import logging
import re

from app.schemas.scanner import (
    ExtractedMicronutrient,
    ExtractedNutritionLabel,
    LabelExtractionDraft,
)

logger = logging.getLogger(__name__)

ALLOWED_IMAGE_MIME_TYPES = {"image/jpeg", "image/png", "image/webp"}
MAX_IMAGE_BYTES = 10 * 1024 * 1024

_UNIT_TO_UG: dict[str, float] = {
    "g": 1_000_000.0,
    "mg": 1_000.0,
    "ug": 1.0,
}

NUTRITION_LABEL_PROMPT = """Extract all structured nutrition facts from this product photo.
Return values PER SERVING matching the Nutrition Facts panel.

Rules:
- Read product name, brand, and barcode if visible.
- Set serving_size_g in grams (convert oz/ml only if clearly printed or equivalent).
- Set serving_description exactly as shown (e.g., "1 cup (240ml)" or "2 cookies (28g)").
- Set servings_per_package and package_weight_g if printed or derivable from net weight.
- Extract calories_kcal, protein_g, carbs_g, fat_g, fiber_g, sugar_g, added_sugar_g, saturated_fat_g, trans_fat_g, cholesterol_mg, and sodium_mg.
- For micronutrients, use canonical snake_case keys such as: vitamin_a, vitamin_c, vitamin_d, vitamin_e, vitamin_k, thiamin, riboflavin, niacin, pantothenic_acid, vitamin_b6, biotin, folate, vitamin_b12, choline, calcium, iron, potassium, magnesium, phosphorus, zinc, copper, manganese, selenium, iodine, chromium, molybdenum, chloride, monounsaturated_fat, polyunsaturated_fat, omega_3_ala, omega_3_epa, omega_3_dha, omega_6, beta_carotene, lutein_zeaxanthin, lycopene, caffeine, sugar_alcohols, allulose, fructose.
- Extract carbohydrate components into micronutrients in grams (unit "g") when printed: `sugar_alcohols` (total sugar alcohols / erythritol / sorbitol / xylitol / maltitol), `allulose`, and `fructose`.
- If a micronutrient shows an absolute amount (mg, mcg/ug, g), provide amount and unit.
- If a micronutrient shows only % Daily Value, provide percent_dv and leave amount null.
- Leave any unreadable or absent field null; do not guess values.
- Add concise notes in warnings if the image is blurry, cropped, or partially obscured.
"""


_NUTRIENT_KEY_ALIASES: dict[str, str] = {
    "sugar_alcohol": "sugar_alcohols",
    "polyols": "sugar_alcohols",
    "polyol": "sugar_alcohols",
}


def _normalize_nutrient_key(raw_key: str) -> str:
    cleaned = raw_key.strip().lower()
    cleaned = re.sub(r"[\s\-]+", "_", cleaned)
    cleaned = re.sub(r"[^a-z0-9_]", "", cleaned)
    return _NUTRIENT_KEY_ALIASES.get(cleaned, cleaned)


def _normalize_unit(raw_unit: str | None) -> str | None:
    if raw_unit is None:
        return None
    unit = raw_unit.strip().lower()
    aliases = {
        "µg": "ug",
        "μg": "ug",
        "mcg": "ug",
        "microgram": "ug",
        "micrograms": "ug",
        "milligram": "mg",
        "milligrams": "mg",
        "gram": "g",
        "grams": "g",
    }
    return aliases.get(unit, unit)


def _convert_mass_unit(amount: float, from_unit: str | None, to_unit: str) -> float:
    norm_from = _normalize_unit(from_unit)
    norm_to = _normalize_unit(to_unit)
    if norm_from is None or norm_to is None or norm_from == norm_to:
        return amount
    from_factor = _UNIT_TO_UG.get(norm_from)
    to_factor = _UNIT_TO_UG.get(norm_to)
    if from_factor is None or to_factor is None:
        return amount
    return (amount * from_factor) / to_factor


def _resolve_micronutrients(
    items: list[ExtractedMicronutrient],
    warnings: list[str],
) -> dict[str, float]:
    try:
        from app.services.nutrients import dv_to_amount, load_canonical_nutrients
    except ImportError:
        dv_to_amount = None
        load_canonical_nutrients = None

    canonical_units: dict[str, str] = {}
    if load_canonical_nutrients is not None:
        canonical_units = {
            item["key"]: item["unit"] for item in load_canonical_nutrients()
        }

    resolved: dict[str, float] = {}
    for item in items:
        key = _normalize_nutrient_key(item.key)
        if not key:
            continue

        if item.amount is not None:
            amount = float(item.amount)
            canonical_unit = canonical_units.get(key)
            if canonical_unit and item.unit:
                amount = _convert_mass_unit(amount, item.unit, canonical_unit)
            if amount >= 0:
                resolved[key] = round(amount, 4)
        elif item.percent_dv is not None:
            if dv_to_amount is None:
                warnings.append(
                    f"Could not convert %DV for {key}: nutrient reference table unavailable."
                )
                continue
            converted = dv_to_amount(key, float(item.percent_dv))
            if converted is None:
                warnings.append(
                    f"Could not convert {item.percent_dv:g}% DV for unknown nutrient '{key}'."
                )
                continue
            amount, _unit = converted
            if amount >= 0:
                resolved[key] = round(float(amount), 4)

    return resolved


def _append_validation_warnings(draft: LabelExtractionDraft) -> None:
    if draft.calories_kcal is None:
        draft.warnings.append("Calories value was not detected on the label.")

    missing_macros = [
        label
        for label, value in (
            ("protein", draft.protein_g),
            ("carbs", draft.carbs_g),
            ("fat", draft.fat_g),
        )
        if value is None
    ]
    if missing_macros:
        draft.warnings.append(
            f"Missing macro values: {', '.join(missing_macros)}."
        )

    if draft.serving_size_g is None:
        draft.warnings.append("Serving size in grams was not detected.")

    if (
        draft.calories_kcal is not None
        and draft.protein_g is not None
        and draft.carbs_g is not None
        and draft.fat_g is not None
    ):
        implied_kcal = 4.0 * draft.protein_g + 4.0 * draft.carbs_g + 9.0 * draft.fat_g
        excluded_carbs = (
            max(0.0, draft.fiber_g or 0.0)
            + max(0.0, draft.micronutrients.get("sugar_alcohols", 0.0))
            + max(0.0, draft.micronutrients.get("allulose", 0.0))
        )
        net_carbs = max(0.0, draft.carbs_g - excluded_carbs)
        net_implied_kcal = 4.0 * draft.protein_g + 4.0 * net_carbs + 9.0 * draft.fat_g
        reported = draft.calories_kcal
        if (
            reported > 0
            and abs(implied_kcal - reported) / reported > 0.25
            and abs(net_implied_kcal - reported) / reported > 0.25
        ):
            draft.warnings.append(
                f"Reported calories ({reported:g} kcal) differ by more than 25% "
                f"from implied macro calories ({implied_kcal:.0f} kcal)."
            )
        elif reported == 0 and implied_kcal > 20 and net_implied_kcal > 20:
            draft.warnings.append(
                f"Reported calories (0 kcal) differ significantly from "
                f"implied macro calories ({implied_kcal:.0f} kcal)."
            )

    deduped: list[str] = []
    seen: set[str] = set()
    for warning in draft.warnings:
        cleaned = warning.strip()
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            deduped.append(cleaned)
    draft.warnings = deduped


def _parse_gemini_response(response: object) -> ExtractedNutritionLabel:
    parsed = getattr(response, "parsed", None)
    if isinstance(parsed, ExtractedNutritionLabel):
        return parsed
    if isinstance(parsed, dict):
        return ExtractedNutritionLabel.model_validate(parsed)

    text = getattr(response, "text", None)
    if isinstance(text, str) and text.strip():
        return ExtractedNutritionLabel.model_validate_json(text)

    raise ValueError("Gemini response did not contain structured nutrition label data.")


def extract_nutrition_label(
    image_bytes: bytes,
    mime_type: str,
    api_key: str,
    model: str,
    barcode: str | None = None,
) -> LabelExtractionDraft:
    from google import genai
    from google.genai import types

    client = genai.Client(api_key=api_key)
    image_part = types.Part.from_bytes(data=image_bytes, mime_type=mime_type)
    prompt = NUTRITION_LABEL_PROMPT
    if barcode:
        prompt = f"{prompt}\nKnown barcode: {barcode}\n"

    response = client.models.generate_content(
        model=model,
        contents=[prompt, image_part],
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=ExtractedNutritionLabel,
            temperature=0.1,
        ),
    )

    extracted = _parse_gemini_response(response)
    warnings = list(extracted.warnings)
    micronutrients = _resolve_micronutrients(extracted.micronutrients, warnings)

    draft = LabelExtractionDraft(
        name=extracted.name,
        brand=extracted.brand,
        barcode=extracted.barcode or barcode,
        serving_size_g=extracted.serving_size_g,
        serving_description=extracted.serving_description,
        servings_per_package=extracted.servings_per_package,
        package_weight_g=extracted.package_weight_g,
        calories_kcal=extracted.calories_kcal,
        protein_g=extracted.protein_g,
        carbs_g=extracted.carbs_g,
        fat_g=extracted.fat_g,
        fiber_g=extracted.fiber_g,
        sugar_g=extracted.sugar_g,
        added_sugar_g=extracted.added_sugar_g,
        saturated_fat_g=extracted.saturated_fat_g,
        trans_fat_g=extracted.trans_fat_g,
        cholesterol_mg=extracted.cholesterol_mg,
        sodium_mg=extracted.sodium_mg,
        micronutrients=micronutrients,
        warnings=warnings,
    )
    _append_validation_warnings(draft)
    return draft
