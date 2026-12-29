from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from datetime import date, timedelta

from fastapi import HTTPException, status
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.config import settings
from app.models.food import Food, FoodNutrient
from app.models.log import FoodLog
from app.models.user import User, UserCarbSettings
from app.routers.goals import compute_net_carbs, get_or_create_carb_settings
from app.schemas.diary import DailyDiaryOut
from app.schemas.suggestions import (
    AiMealIdea,
    AiMealIdeaItem,
    AiMealSuggestionsOut,
    DailySuggestionsOut,
    FoodSuggestionItem,
    LowMicronutrient,
    RemainingTargets,
    SuggestionFocus,
    UnitType,
    _GeminiAiMealIdeaItem,
    _GeminiAiMealSuggestionsPayload,
)
from app.services.diary import get_daily_diary
from app.services.images import get_food_image_urls_map
from app.services.recipes import resolve_food_unit
from app.services.sharing import get_owner_names_map, get_shared_owner_ids

logger = logging.getLogger(__name__)

_NOISE_CATEGORY_SUBSTRINGS = (
    "baby",
    "spice",
    "herbs",
    "fats and oils",
    "baking",
)
_NOISE_NAME_SUBSTRINGS = (
    "babyfood",
    "infant formula",
    "leavening",
    "yeast",
    "gelatin",
    "baking powder",
    "spices,",
    "seasoning",
)
_ANIMAL_CATEGORY_SUBSTRINGS = (
    "meat",
    "poultry",
    "finfish",
    "beef",
    "pork",
    "lamb",
    "shellfish",
    "egg",
)
_ANIMAL_NAME_HINTS = (
    "chicken",
    "turkey",
    "beef",
    "pork",
    "lamb",
    "veal",
    "salmon",
    "tuna",
    "cod",
    "tilapia",
    "trout",
    "halibut",
    "shrimp",
    "crab",
    "lobster",
    "scallop",
    "oyster",
    "egg",
    "duck",
    "venison",
    "bison",
)
_DEDUP_STOP_WORDS = {
    "cooked",
    "grilled",
    "roasted",
    "steamed",
    "boiled",
    "baked",
    "broiled",
    "braised",
    "fried",
    "sauteed",
    "stewed",
    "microwaved",
    "pan",
    "dry",
    "heat",
    "drained",
    "undrained",
    "salted",
    "unsalted",
    "skinless",
    "boneless",
    "meat",
    "only",
    "prepared",
    "unenriched",
    "enriched",
    "canned",
    "frozen",
    "with",
    "without",
    "added",
    "solids",
    "liquid",
    "water",
    "oil",
    "all",
    "grades",
    "trimmed",
    "separable",
    "lean",
    "and",
    "or",
    "broiler",
    "fryers",
    "roasters",
    "mature",
}


@dataclass
class _ScoredCandidate:
    food: Food
    score: float
    item: FoodSuggestionItem
    base_key: str


def _is_noise_food(food: Food) -> bool:
    name_l = (food.name or "").strip().lower()
    cat_l = (food.category or "").strip().lower()

    if any(token in cat_l for token in _NOISE_CATEGORY_SUBSTRINGS):
        return True
    if any(token in name_l for token in _NOISE_NAME_SUBSTRINGS):
        return True

    is_raw = ", raw" in name_l or name_l.endswith(" raw")
    if is_raw:
        if any(token in cat_l for token in _ANIMAL_CATEGORY_SUBSTRINGS):
            return True
        if not cat_l and any(hint in name_l for hint in _ANIMAL_NAME_HINTS):
            return True

    return False


def _base_dedup_key(name: str) -> str:
    tokens: list[str] = []
    for part in name.lower().split(",")[:3]:
        for word in re.findall(r"[a-z0-9]+", part):
            if word in _DEDUP_STOP_WORDS or len(word) <= 1:
                continue
            tokens.append(word)
            if len(tokens) >= 3:
                return "_".join(tokens)
    return "_".join(tokens) if tokens else name.strip().lower()[:24]


def _pick_default_serving(
    db: Session,
    food: Food,
) -> tuple[float, UnitType, int | None, float | None, float, str] | None:
    """Return (quantity, unit_type, portion_id, resolved_grams, basis_factor, unit_label)."""
    candidates: list[tuple[float, UnitType, int | None]] = []

    default_portion = next((p for p in food.portions if p.is_default), None)
    if default_portion is not None:
        candidates.append((1.0, "portion", default_portion.id))

    if (food.serving_size_g and food.serving_size_g > 0) or food.basis_unit == "serving":
        candidates.append((1.0, "serving", None))

    if food.basis_unit == "g" or (food.serving_size_g and food.serving_size_g > 0):
        candidates.append((100.0, "g", None))

    for qty, unit_type, portion_id in candidates:
        try:
            grams, factor, label = resolve_food_unit(db, food, qty, unit_type, portion_id)
            return qty, unit_type, portion_id, grams, factor, label
        except HTTPException:
            continue

    return None


def _get_food_carb_components(food: Food) -> tuple[float, float, float]:
    sugar_alcohols = 0.0
    allulose = 0.0
    fructose = 0.0
    for fn in food.nutrient_values:
        if fn.nutrient is None:
            continue
        key = fn.nutrient.key
        if key == "sugar_alcohols":
            sugar_alcohols = float(fn.amount_per_basis or 0.0)
        elif key == "allulose":
            allulose = float(fn.amount_per_basis or 0.0)
        elif key == "fructose":
            fructose = float(fn.amount_per_basis or 0.0)
    return sugar_alcohols, allulose, fructose


def _compute_remaining_and_context(
    diary: DailyDiaryOut,
) -> tuple[RemainingTargets, list[str], list[LowMicronutrient]]:
    goals = diary.goals
    totals = diary.totals
    carb_mode = goals.carb_mode

    consumed_carbs = totals.net_carbs_g if carb_mode == "net" else totals.carbs_g
    remaining = RemainingTargets(
        calories_kcal=round(goals.calories_kcal - totals.calories_kcal, 2),
        protein_g=round(goals.protein_g - totals.protein_g, 2),
        carbs_g=round(goals.carbs_g - consumed_carbs, 2),
        fat_g=round(goals.fat_g - totals.fat_g, 2),
        fiber_g=round(goals.fiber_g - totals.fiber_g, 2),
        sugar_g=round(goals.sugar_g - totals.sugar_g, 2),
        sodium_mg=round(goals.sodium_mg - totals.sodium_mg, 2),
    )

    epa_dha_g = sum(
        float(m.total_amount)
        for m in diary.micronutrients
        if m.key in ("omega_3_epa", "omega_3_dha")
    )

    low_micros = [
        LowMicronutrient(
            key=m.key,
            name=m.name,
            unit=m.unit,
            percent_dv=round(float(m.percent_dv), 1),
            total_amount=round(float(m.total_amount), 2),
            fda_daily_value=float(m.fda_daily_value),
        )
        for m in diary.micronutrients
        if m.fda_daily_value is not None
        and m.percent_dv is not None
        and m.percent_dv < 50.0
        and not (m.key == "omega_3_ala" and epa_dha_g >= 0.25)
    ]
    low_micros.sort(key=lambda m: m.percent_dv)
    low_micros = low_micros[:5]

    highlights: list[str] = []
    if remaining.protein_g >= 15:
        highlights.append(f"{remaining.protein_g:.0f}g protein remaining")
    if remaining.fat_g <= 5:
        highlights.append("Fat budget reached — favoring lean foods")
    if remaining.fiber_g >= 6:
        highlights.append(f"{remaining.fiber_g:.0f}g fiber remaining")
    carb_label = "net carbs" if carb_mode == "net" else "carbs"
    if remaining.carbs_g <= 5 and len(highlights) < 4:
        highlights.append(f"Low {carb_label} remaining — favoring low-carb picks")
    elif remaining.carbs_g >= 25 and len(highlights) < 4:
        highlights.append(f"{remaining.carbs_g:.0f}g {carb_label} remaining")
    if remaining.calories_kcal <= 0 and len(highlights) < 4:
        highlights.append("Calorie target reached — favoring light options")
    elif remaining.calories_kcal > 0 and len(highlights) < 4:
        highlights.append(f"{remaining.calories_kcal:.0f} kcal remaining")

    return remaining, highlights[:4], low_micros


def _load_candidate_foods(
    db: Session,
    user: User,
    shared_owner_ids: list[int],
) -> tuple[list[Food], set[int]]:
    load_opts = (
        selectinload(Food.portions),
        selectinload(Food.nutrient_values).selectinload(FoodNutrient.nutrient),
    )

    owner_filter = (
        or_(Food.owner_user_id == user.id, Food.owner_user_id.in_(shared_owner_ids))
        if shared_owner_ids
        else (Food.owner_user_id == user.id)
    )
    user_foods = list(
        db.scalars(
            select(Food)
            .options(*load_opts)
            .where(Food.is_archived.is_(False), owner_filter)
            .order_by(Food.updated_at.desc(), Food.id.desc())
            .limit(300)
        )
    )

    recent_cutoff = date.today() - timedelta(days=30)
    recent_food_ids = {
        int(fid)
        for fid in db.scalars(
            select(FoodLog.food_id)
            .where(
                FoodLog.user_id == user.id,
                FoodLog.log_date >= recent_cutoff,
                FoodLog.food_id.is_not(None),
            )
            .distinct()
            .limit(100)
        ).all()
        if fid is not None
    }

    recent_foods: list[Food] = []
    if recent_food_ids:
        vis_filter = (
            or_(
                Food.owner_user_id.is_(None),
                Food.owner_user_id == user.id,
                Food.owner_user_id.in_(shared_owner_ids),
            )
            if shared_owner_ids
            else or_(Food.owner_user_id.is_(None), Food.owner_user_id == user.id)
        )
        recent_foods = list(
            db.scalars(
                select(Food)
                .options(*load_opts)
                .where(
                    Food.id.in_(recent_food_ids),
                    Food.is_archived.is_(False),
                    vis_filter,
                )
            )
        )

    high_protein_foods = list(
        db.scalars(
            select(Food)
            .options(*load_opts)
            .where(
                Food.is_archived.is_(False),
                Food.owner_user_id.is_(None),
                Food.protein_g >= 12.0,
            )
            .order_by((Food.protein_g / (Food.fat_g + 1.0)).desc(), Food.protein_g.desc())
            .limit(120)
        )
    )

    high_fiber_foods = list(
        db.scalars(
            select(Food)
            .options(*load_opts)
            .where(
                Food.is_archived.is_(False),
                Food.owner_user_id.is_(None),
                Food.fiber_g.is_not(None),
                Food.fiber_g >= 2.0,
            )
            .order_by(
                (Food.fiber_g / func.max(Food.calories_kcal, 10.0)).desc(),
                Food.fiber_g.desc(),
            )
            .limit(80)
        )
    )

    balanced_foods = list(
        db.scalars(
            select(Food)
            .options(*load_opts)
            .where(
                Food.is_archived.is_(False),
                Food.owner_user_id.is_(None),
                Food.calories_kcal.between(40.0, 450.0),
                Food.protein_g >= 6.0,
            )
            .order_by(
                (
                    (Food.protein_g + func.coalesce(Food.fiber_g, 0.0) * 2.0)
                    / (Food.fat_g + 2.0)
                ).desc()
            )
            .limit(80)
        )
    )

    deduped: dict[int, Food] = {}
    for group in (
        user_foods,
        recent_foods,
        high_protein_foods,
        high_fiber_foods,
        balanced_foods,
    ):
        for food in group:
            if food.id not in deduped:
                deduped[food.id] = food

    return list(deduped.values()), recent_food_ids


def _score_candidate(
    food: Food,
    *,
    kcal: float,
    protein: float,
    carbs: float,
    net_carbs: float,
    fat: float,
    fiber: float,
    sugar: float,
    sodium: float,
    remaining: RemainingTargets,
    focus: SuggestionFocus,
    carb_mode: str,
    in_user_library: bool,
    is_shared: bool,
    is_own_recipe: bool,
    is_recent: bool,
) -> tuple[float, list[str]]:
    eff_carbs = net_carbs if carb_mode == "net" else carbs
    safe_kcal = max(kcal, 25.0)

    prot_density = (protein * 4.0) / safe_kcal  # 0..1
    fiber_density = (fiber * 10.0) / safe_kcal
    carb_density = (eff_carbs * 4.0) / safe_kcal

    prot_def = max(remaining.protein_g, 0.0)
    fiber_def = max(remaining.fiber_g, 0.0)
    carb_def = max(remaining.carbs_g, 0.0)
    fat_tight = remaining.fat_g <= 5.0
    cal_tight = remaining.calories_kcal <= 0.0

    # Target weights per focus mode
    if focus == "protein":
        w_prot, w_fiber, w_carb = 4.0, 0.4, 0.1
    elif focus == "fiber":
        w_prot, w_fiber, w_carb = 0.5, 4.2, 0.2
    elif focus == "carbs":
        w_prot, w_fiber, w_carb = 0.5, 0.8, 3.8
    elif focus == "balanced":
        w_prot, w_fiber, w_carb = 1.8, 1.8, 1.0
    else:  # auto
        if prot_def > 15.0:
            w_prot = 3.2
        elif prot_def > 5.0:
            w_prot = 1.8
        else:
            w_prot = 0.6

        if fiber_def > 6.0:
            w_fiber = 2.6
        elif fiber_def > 2.0:
            w_fiber = 1.3
        else:
            w_fiber = 0.4

        if carb_def > 25.0 and prot_def <= 15.0:
            w_carb = 2.4
        elif carb_def > 15.0:
            w_carb = 0.7
        else:
            w_carb = 0.0

    score = 0.0
    score += w_prot * (min(protein, 40.0) * 0.6 + prot_density * 26.0)
    score += w_fiber * (min(fiber, 15.0) * 1.4 + fiber_density * 18.0)
    if w_carb > 0:
        if carb_def > 0:
            score += w_carb * (min(eff_carbs, 45.0) * 0.35 + carb_density * 16.0)

    # Focus-specific minimums so pure zero-target foods don't win a focused query.
    if focus == "protein" and protein < 5.0:
        score -= 25.0
    if focus == "fiber" and fiber < 2.0:
        score -= 25.0
    if focus == "carbs" and eff_carbs < 5.0:
        score -= 25.0
    if focus == "balanced":
        balance_bonus = (
            min(protein, 30.0) * 0.35
            + min(fiber, 10.0) * 0.9
            + min(eff_carbs, 35.0) * 0.15
        )
        score += balance_bonus
        if remaining.calories_kcal > 100 and kcal <= remaining.calories_kcal * 0.6:
            score += 8.0

    # Hard budget penalties
    if fat_tight:
        if fat > 5.0:
            score -= 55.0 + (fat - 5.0) * 7.0
        elif fat > 2.0:
            score -= (fat - 2.0) * 6.0
        else:
            score += 12.0
    elif remaining.fat_g < 15.0 and fat > remaining.fat_g:
        score -= (fat - max(remaining.fat_g, 0.0)) * 4.5

    if remaining.calories_kcal > 0.0:
        if kcal > remaining.calories_kcal * 1.05:
            over_ratio = (kcal - remaining.calories_kcal) / max(remaining.calories_kcal, 50.0)
            score -= 45.0 + min(over_ratio * 40.0, 60.0)
    else:
        # Calorie budget reached/exceeded -> strongly favor light options.
        score -= kcal * 0.22
        if kcal <= 120.0 and (protein >= 8.0 or fiber >= 3.0):
            score += 16.0

    if remaining.carbs_g <= 5.0 and eff_carbs > 10.0:
        score -= (eff_carbs - 10.0) * 2.2
    if remaining.sugar_g <= 10.0 and sugar > 8.0:
        score -= 14.0 + (sugar - 8.0) * 1.5
    if remaining.sodium_mg <= 500.0 and sodium > 450.0:
        score -= 14.0 + (sodium - 450.0) * 0.03

    # Modest personal library boost
    if in_user_library:
        score += 10.0 if (is_own_recipe or is_recent) else 7.0

    # Concise human-readable reasons (1-3 tags)
    reasons: list[str] = []
    if is_own_recipe:
        reasons.append("Your recipe")
    elif is_shared and food.source == "recipe":
        reasons.append("Shared recipe")
    elif is_recent:
        reasons.append("Recently logged")

    if focus == "fiber" or (fiber >= 5.0 and fiber_def > 6.0):
        if fiber >= 4.0:
            reasons.append("High fiber")
    if protein >= 18.0 or (protein >= 10.0 and prot_density >= 0.35):
        if "High protein" not in reasons:
            reasons.append("High protein")
    if fiber >= 4.0 and "High fiber" not in reasons:
        reasons.append("High fiber")
    if eff_carbs >= 18.0 and focus == "carbs":
        reasons.append("Good net carbs" if carb_mode == "net" else "Good carbs")
    if fat <= 1.5 and (fat_tight or kcal >= 50.0):
        reasons.append("Very low fat")
    elif fat <= 3.5 and fat_tight:
        reasons.append("Lean choice")
    if cal_tight and kcal <= 130.0:
        reasons.append("Light option")
    if remaining.carbs_g <= 10.0 and eff_carbs <= 5.0:
        reasons.append("Low carb")

    if not reasons:
        if protein >= 8.0:
            reasons.append("Solid protein")
        elif fiber >= 2.5:
            reasons.append("Adds fiber")
        else:
            reasons.append("Fits today's targets")

    return score, reasons[:3]


def _build_local_suggestions(
    db: Session,
    user: User,
    target_date: date,
    focus: SuggestionFocus,
    limit: int,
) -> tuple[DailyDiaryOut, UserCarbSettings, DailySuggestionsOut, set[int]]:
    diary = get_daily_diary(db, user, target_date)
    carb_settings = get_or_create_carb_settings(db, user.id)
    remaining, highlights, low_micros = _compute_remaining_and_context(diary)

    shared_owner_ids = get_shared_owner_ids(db, user.id)
    shared_owner_set = set(shared_owner_ids)
    candidates, recent_food_ids = _load_candidate_foods(db, user, shared_owner_ids)

    owner_names = get_owner_names_map(
        db,
        {
            f.owner_user_id
            for f in candidates
            if f.owner_user_id is not None and f.owner_user_id != user.id
        },
    )

    scored_items: list[_ScoredCandidate] = []
    visible_food_ids: set[int] = set()

    for food in candidates:
        visible_food_ids.add(food.id)
        if _is_noise_food(food):
            continue

        serving = _pick_default_serving(db, food)
        if serving is None:
            continue
        qty, unit_type, portion_id, grams, factor, unit_label = serving

        kcal = float(food.calories_kcal or 0.0) * factor
        if kcal < 25.0:
            continue

        protein = float(food.protein_g or 0.0) * factor
        carbs = float(food.carbs_g or 0.0) * factor
        fat = float(food.fat_g or 0.0) * factor
        fiber = float(food.fiber_g or 0.0) * factor
        sugar = float(food.sugar_g or 0.0) * factor
        sodium = float(food.sodium_mg or 0.0) * factor
        sa_basis, al_basis, fr_basis = _get_food_carb_components(food)
        net_carbs = compute_net_carbs(
            carbs,
            fiber,
            sa_basis * factor,
            al_basis * factor,
            fr_basis * factor,
            carb_settings,
        )

        is_own = food.owner_user_id == user.id
        is_shared = (
            food.owner_user_id is not None and food.owner_user_id in shared_owner_set
        )
        is_recent = food.id in recent_food_ids
        in_library = is_own or is_shared or is_recent

        score, reasons = _score_candidate(
            food,
            kcal=kcal,
            protein=protein,
            carbs=carbs,
            net_carbs=net_carbs,
            fat=fat,
            fiber=fiber,
            sugar=sugar,
            sodium=sodium,
            remaining=remaining,
            focus=focus,
            carb_mode=diary.goals.carb_mode,
            in_user_library=in_library,
            is_shared=is_shared,
            is_own_recipe=is_own and food.source == "recipe",
            is_recent=is_recent,
        )

        owner_name = (
            owner_names.get(food.owner_user_id)
            if (food.owner_user_id is not None and food.owner_user_id != user.id)
            else None
        )

        item = FoodSuggestionItem(
            food_id=food.id,
            name=food.name,
            brand=food.brand,
            source=food.source,
            category=food.category,
            image_url=None,
            owner_name=owner_name,
            recommended_quantity=qty,
            unit_type=unit_type,
            portion_id=portion_id,
            unit_label=unit_label,
            resolved_grams=round(grams, 2) if grams is not None else None,
            calories_kcal=round(kcal, 1),
            protein_g=round(protein, 1),
            carbs_g=round(carbs, 1),
            net_carbs_g=round(net_carbs, 1),
            fat_g=round(fat, 1),
            fiber_g=round(fiber, 1),
            reasons=reasons,
            in_user_library=in_library,
        )
        scored_items.append(
            _ScoredCandidate(
                food=food,
                score=score,
                item=item,
                base_key=_base_dedup_key(food.name),
            )
        )

    scored_items.sort(key=lambda c: (-c.score, c.item.name.lower()))

    selected: list[_ScoredCandidate] = []
    overflow: list[_ScoredCandidate] = []
    seen_base_counts: dict[str, int] = {}

    for cand in scored_items:
        count = seen_base_counts.get(cand.base_key, 0)
        if count == 0:
            selected.append(cand)
            seen_base_counts[cand.base_key] = 1
            if len(selected) >= limit:
                break
        elif count < 2:
            overflow.append(cand)
            seen_base_counts[cand.base_key] = count + 1

    if len(selected) < limit:
        for cand in overflow:
            selected.append(cand)
            if len(selected) >= limit:
                break

    image_urls = get_food_image_urls_map(
        db,
        [c.food.id for c in selected],
        user.id,
        shared_owner_ids=shared_owner_ids,
    )
    final_items: list[FoodSuggestionItem] = []
    for cand in selected:
        url = image_urls.get(cand.food.id)
        if url is not None:
            cand.item.image_url = url
        final_items.append(cand.item)

    result = DailySuggestionsOut(
        date=target_date,
        focus=focus,
        carb_mode=diary.goals.carb_mode,
        gemini_enabled=bool(settings.GEMINI_API_KEY),
        remaining=remaining,
        highlights=highlights,
        low_micronutrients=low_micros,
        suggestions=final_items,
    )
    return diary, carb_settings, result, visible_food_ids


def get_daily_suggestions(
    db: Session,
    user: User,
    target_date: date,
    focus: SuggestionFocus = "auto",
    limit: int = 12,
) -> DailySuggestionsOut:
    _diary, _carb_settings, result, _visible_ids = _build_local_suggestions(
        db, user, target_date, focus, limit
    )
    return result


def _parse_gemini_ideas(response: object) -> _GeminiAiMealSuggestionsPayload:
    parsed = getattr(response, "parsed", None)
    if isinstance(parsed, _GeminiAiMealSuggestionsPayload):
        return parsed
    if isinstance(parsed, dict):
        return _GeminiAiMealSuggestionsPayload.model_validate(parsed)

    text = getattr(response, "text", None)
    if isinstance(text, str) and text.strip():
        return _GeminiAiMealSuggestionsPayload.model_validate_json(text)

    raise ValueError("Gemini response did not contain structured meal ideas.")


def _call_gemini_suggestions(
    prompt: str,
    api_key: str,
    model: str,
) -> _GeminiAiMealSuggestionsPayload:
    from google import genai
    from google.genai import types

    client = genai.Client(api_key=api_key)
    response = client.models.generate_content(
        model=model,
        contents=[prompt],
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=_GeminiAiMealSuggestionsPayload,
            temperature=0.4,
        ),
    )
    return _parse_gemini_ideas(response)


_COOKED_CUE_WORDS = (
    "cooked",
    "steamed",
    "roasted",
    "baked",
    "grilled",
    "poached",
    "scrambled",
    "boiled",
    "sauteed",
    "sautéed",
    "fried",
    "broiled",
    "braised",
)
_AMOUNT_RE = re.compile(
    r"^\s*(?:(?P<whole>\d+)\s+)?(?P<frac>\d+/\d+|\d+(?:\.\d+)?)\s*(?P<unit>[a-zA-Z]+)?",
)
_UNIT_ALIASES: dict[str, str] = {
    "oz": "oz",
    "ounce": "oz",
    "ounces": "oz",
    "g": "g",
    "gram": "g",
    "grams": "g",
    "lb": "lb",
    "lbs": "lb",
    "pound": "lb",
    "pounds": "lb",
    "cup": "cup",
    "cups": "cup",
    "tbsp": "tbsp",
    "tbs": "tbsp",
    "tablespoon": "tbsp",
    "tablespoons": "tbsp",
    "tsp": "tsp",
    "teaspoon": "tsp",
    "teaspoons": "tsp",
    "slice": "slice",
    "slices": "slice",
    "scoop": "scoop",
    "scoops": "scoop",
    "medium": "medium",
    "large": "large",
    "small": "small",
    "serving": "serving",
    "servings": "serving",
}
_PORTION_SEARCH_ALIASES: dict[str, tuple[str, ...]] = {
    "cup": ("cup",),
    "tbsp": ("tbsp", "tablespoon"),
    "tsp": ("tsp", "teaspoon"),
    "slice": ("slice",),
    "scoop": ("scoop",),
    "medium": ("medium",),
    "large": ("large",),
    "small": ("small",),
}


def _parse_amount(raw_amount: str | None) -> tuple[float | None, str | None]:
    if not raw_amount:
        return None, None
    match = _AMOUNT_RE.match(raw_amount.strip())
    if not match:
        return None, None
    frac_str = match.group("frac")
    whole_str = match.group("whole")
    try:
        if "/" in frac_str:
            num, den = frac_str.split("/", 1)
            val = float(num) / float(den)
        else:
            val = float(frac_str)
        if whole_str:
            val += float(whole_str)
    except (ValueError, ZeroDivisionError):
        return None, None
    if val <= 0:
        return None, None
    raw_unit = match.group("unit")
    norm_unit = _UNIT_ALIASES.get(raw_unit.lower()) if raw_unit else None
    return val, norm_unit


def _load_visible_food_with_portions(
    db: Session,
    food_id: int,
    user: User,
    shared_owner_ids: set[int],
) -> Food | None:
    food = db.scalar(
        select(Food)
        .options(selectinload(Food.portions))
        .where(Food.id == food_id, Food.is_archived.is_(False))
    )
    if food is None:
        return None
    if food.owner_user_id is None or food.owner_user_id == user.id:
        return food
    if food.owner_user_id in shared_owner_ids:
        return food
    return None


def _pick_food_match_from_search(
    db: Session,
    user: User,
    raw_item: _GeminiAiMealIdeaItem,
    shared_owner_ids: set[int],
) -> Food | None:
    from app.routers.foods import _search_foods_impl

    queries: list[str] = []
    if raw_item.search_query and raw_item.search_query.strip():
        queries.append(raw_item.search_query.strip())
    if raw_item.name and raw_item.name.strip():
        cleaned_name = raw_item.name.strip()
        if cleaned_name.lower() not in {q.lower() for q in queries}:
            queries.append(cleaned_name)

    if not queries:
        return None

    intent_text = f"{raw_item.name or ''} {raw_item.search_query or ''}".lower()
    wants_cooked = any(word in intent_text for word in _COOKED_CUE_WORDS)

    for query in queries:
        summaries = _search_foods_impl(db, user, query, None, None, 8, 0)
        if not summaries:
            continue

        ids = [s.id for s in summaries]
        foods_by_id = {
            f.id: f
            for f in db.scalars(
                select(Food)
                .options(selectinload(Food.portions))
                .where(
                    Food.id.in_(ids),
                    Food.is_archived.is_(False),
                )
            ).all()
        }
        ordered = [
            foods_by_id[fid]
            for fid in ids
            if fid in foods_by_id
            and (
                foods_by_id[fid].owner_user_id is None
                or foods_by_id[fid].owner_user_id == user.id
                or foods_by_id[fid].owner_user_id in shared_owner_ids
            )
        ]
        if not ordered:
            continue

        non_noise = [f for f in ordered if not _is_noise_food(f)]
        pool = non_noise if non_noise else ordered

        def _prep_rank(idx_and_food: tuple[int, Food]) -> tuple[int, int]:
            idx, f = idx_and_food
            nl = (f.name or "").lower()
            is_raw = ", raw" in nl or nl.endswith(" raw")
            is_cooked = any(word in nl for word in _COOKED_CUE_WORDS)
            if wants_cooked:
                if is_cooked and not is_raw:
                    return (0, idx)
                if not is_raw:
                    return (1, idx)
                return (2, idx)
            return (0, idx)

        best_food = min(enumerate(pool), key=_prep_rank)[1]
        return best_food

    return None


def _resolve_ai_idea_item(
    db: Session,
    user: User,
    raw_item: _GeminiAiMealIdeaItem,
    shared_owner_ids: set[int],
) -> AiMealIdeaItem:
    food: Food | None = None
    if raw_item.matched_food_id is not None:
        food = _load_visible_food_with_portions(
            db, raw_item.matched_food_id, user, shared_owner_ids
        )

    if food is None:
        food = _pick_food_match_from_search(db, user, raw_item, shared_owner_ids)

    if food is None:
        return AiMealIdeaItem(
            name=raw_item.name,
            amount=raw_item.amount,
            matched_food_id=None,
        )

    parsed_qty, parsed_unit = _parse_amount(raw_item.amount)
    resolved: tuple[float, UnitType, int | None, str] | None = None

    def _try_unit(qty: float, unit_type: UnitType, portion_id: int | None) -> bool:
        nonlocal resolved
        try:
            _g, _factor, label = resolve_food_unit(db, food, qty, unit_type, portion_id)
        except HTTPException:
            return False
        resolved = (qty, unit_type, portion_id, label)
        return True

    if parsed_qty is not None and parsed_unit in ("g", "oz", "lb"):
        _try_unit(parsed_qty, parsed_unit, None)  # type: ignore[arg-type]

    if resolved is None and parsed_qty is not None and parsed_unit in _PORTION_SEARCH_ALIASES:
        aliases = _PORTION_SEARCH_ALIASES[parsed_unit]
        for portion in food.portions:
            pl = (portion.label or "").lower()
            if any(re.search(rf"\b{re.escape(alias)}\b", pl) for alias in aliases):
                if _try_unit(parsed_qty, "portion", portion.id):
                    break

    if resolved is None and parsed_qty is not None and parsed_unit == "serving":
        _try_unit(parsed_qty, "serving", None)

    if resolved is None and raw_item.quantity_g is not None and raw_item.quantity_g > 0:
        _try_unit(round(float(raw_item.quantity_g), 1), "g", None)

    if resolved is None:
        default_serving = _pick_default_serving(db, food)
        if default_serving is not None:
            d_qty, d_unit, d_portion_id, _d_grams, _d_factor, d_label = default_serving
            resolved = (d_qty, d_unit, d_portion_id, d_label)

    if resolved is None:
        return AiMealIdeaItem(
            name=raw_item.name,
            amount=raw_item.amount,
            matched_food_id=None,
        )

    rec_qty, rec_unit, rec_portion_id, rec_label = resolved
    return AiMealIdeaItem(
        name=raw_item.name,
        amount=raw_item.amount,
        matched_food_id=food.id,
        matched_food_name=food.name,
        recommended_quantity=rec_qty,
        unit_type=rec_unit,
        portion_id=rec_portion_id,
        unit_label=rec_label,
    )


def prepare_ai_suggestions_prompt(
    db: Session,
    user: User,
    target_date: date,
    focus: SuggestionFocus,
    preferences: str | None,
) -> tuple[str, set[int]]:
    diary, _carb_settings, local, visible_food_ids = _build_local_suggestions(
        db, user, target_date, focus, limit=15
    )

    carb_label = "Net Carbs" if local.carb_mode == "net" else "Total Carbs"
    r = local.remaining

    eaten_lines = [
        f"- {e.meal_slot}: {e.food_name_snapshot} ({e.unit_label}, {e.calories_kcal:.0f} kcal)"
        for slot in ("breakfast", "lunch", "dinner", "snack")
        for e in getattr(diary.meals, slot)
    ]
    eaten_block = "\n".join(eaten_lines) if eaten_lines else "- Nothing logged yet today"

    low_micro_lines = [
        f"- {m.name}: {m.percent_dv:.0f}% DV ({m.total_amount:g}/{m.fda_daily_value:g} {m.unit})"
        for m in local.low_micronutrients
    ]
    low_micro_block = "\n".join(low_micro_lines) if low_micro_lines else "- None highlighted"

    candidate_lines = [
        f"- [id={s.food_id}] {s.name} ({s.unit_label}: {s.calories_kcal:.0f} kcal, "
        f"P {s.protein_g:.1f}g, {'NC' if local.carb_mode == 'net' else 'C'} "
        f"{s.net_carbs_g if local.carb_mode == 'net' else s.carbs_g:.1f}g, "
        f"F {s.fat_g:.1f}g, Fiber {s.fiber_g:.1f}g)"
        for s in local.suggestions
    ]
    candidate_block = "\n".join(candidate_lines) if candidate_lines else "- None available"

    pref_line = preferences.strip() if preferences else "None specified"

    prompt = (
        "You are a practical nutrition assistant helping a user balance the rest of their day.\n"
        "Generate 3 realistic, tasty meal or snack ideas that fit their remaining nutrition targets.\n\n"
        f"Date: {target_date.isoformat()}\n"
        f"Focus mode: {focus}\n"
        f"Carb tracking mode: {carb_label}\n"
        f"User preferences: {pref_line}\n\n"
        "Remaining targets (negative means already exceeded):\n"
        f"- Calories: {r.calories_kcal:.0f} kcal\n"
        f"- Protein: {r.protein_g:.1f} g\n"
        f"- {carb_label}: {r.carbs_g:.1f} g\n"
        f"- Fat: {r.fat_g:.1f} g\n"
        f"- Fiber: {r.fiber_g:.1f} g\n"
        f"- Sugar limit remaining: {r.sugar_g:.1f} g\n"
        f"- Sodium limit remaining: {r.sodium_mg:.0f} mg\n\n"
        "Foods eaten today:\n"
        f"{eaten_block}\n\n"
        "Low micronutrients today:\n"
        f"{low_micro_block}\n\n"
        "Available high-scoring foods & user recipes (use matched_food_id when referencing one of these exact items, otherwise null):\n"
        f"{candidate_block}\n\n"
        "Rules:\n"
        "- Return 3 practical meal ideas in `ideas`.\n"
        "- Respect exceeded budgets (e.g., if fat remaining <= 5g, keep meals very lean).\n"
        "- Only set `matched_food_id` to an exact integer ID listed above; otherwise use null.\n"
        "- For EVERY ingredient in `items`, also provide:\n"
        "  - `search_query`: a short, clean food name for database lookup (e.g. \"shrimp cooked\", \"broccoli cooked\", \"lemon juice\").\n"
        "  - `quantity_g`: estimated gram weight matching `amount` (e.g. \"12 oz\" -> 340, \"2 cups\" -> 180, \"1 tbsp\" -> 15).\n"
        "- Keep summaries and `why_it_fits` concise and concrete.\n"
    )
    return prompt, visible_food_ids


def resolve_ai_meal_suggestions(
    db: Session,
    user: User,
    raw: _GeminiAiMealSuggestionsPayload,
    target_date: date,
    focus: SuggestionFocus,
) -> AiMealSuggestionsOut:
    shared_owner_ids = set(get_shared_owner_ids(db, user.id))
    ideas: list[AiMealIdea] = []
    for idea in raw.ideas:
        resolved_items = [
            _resolve_ai_idea_item(db, user, item, shared_owner_ids)
            for item in idea.items
        ]
        ideas.append(
            AiMealIdea(
                title=idea.title,
                meal_slot=idea.meal_slot,
                summary=idea.summary,
                why_it_fits=idea.why_it_fits,
                estimated_calories_kcal=idea.estimated_calories_kcal,
                estimated_protein_g=idea.estimated_protein_g,
                estimated_carbs_g=idea.estimated_carbs_g,
                estimated_fat_g=idea.estimated_fat_g,
                estimated_fiber_g=idea.estimated_fiber_g,
                items=resolved_items,
            )
        )
    return AiMealSuggestionsOut(date=target_date, focus=focus, ideas=ideas)


def call_gemini_meal_suggestions(prompt: str) -> _GeminiAiMealSuggestionsPayload:
    api_key = settings.GEMINI_API_KEY
    if not api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Gemini API is not configured. Set GEMINI_API_KEY to enable AI meal suggestions.",
        )

    try:
        return _call_gemini_suggestions(prompt, api_key, settings.GEMINI_MODEL)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Gemini meal suggestions request failed")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Gemini meal suggestion failed: {exc}",
        ) from exc


def sanitize_ai_ideas(
    payload: _GeminiAiMealSuggestionsPayload,
    visible_food_ids: set[int],
) -> list[AiMealIdea]:
    sanitized: list[AiMealIdea] = []
    for idea in payload.ideas:
        cleaned_items = [
            AiMealIdeaItem(
                name=item.name,
                amount=item.amount,
                matched_food_id=(
                    item.matched_food_id
                    if item.matched_food_id in visible_food_ids
                    else None
                ),
            )
            for item in idea.items
        ]
        sanitized.append(
            AiMealIdea(
                title=idea.title,
                meal_slot=idea.meal_slot,
                summary=idea.summary,
                why_it_fits=idea.why_it_fits,
                estimated_calories_kcal=idea.estimated_calories_kcal,
                estimated_protein_g=idea.estimated_protein_g,
                estimated_carbs_g=idea.estimated_carbs_g,
                estimated_fat_g=idea.estimated_fat_g,
                estimated_fiber_g=idea.estimated_fiber_g,
                items=cleaned_items,
            )
        )
    return sanitized


def generate_ai_meal_suggestions(
    prompt: str,
    target_date: date,
    focus: SuggestionFocus,
    visible_food_ids: set[int],
) -> AiMealSuggestionsOut:
    api_key = settings.GEMINI_API_KEY
    if not api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Gemini API is not configured. Set GEMINI_API_KEY to enable AI meal suggestions.",
        )

    try:
        raw = _call_gemini_suggestions(prompt, api_key, settings.GEMINI_MODEL)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Gemini meal suggestions request failed")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Gemini meal suggestion failed: {exc}",
        ) from exc

    return AiMealSuggestionsOut(
        date=target_date,
        focus=focus,
        ideas=sanitize_ai_ideas(raw, visible_food_ids),
    )
