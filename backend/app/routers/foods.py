from __future__ import annotations

import re
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import and_, desc, func, or_, select, text
from sqlalchemy.orm import Session, selectinload

from app.database import delete_food_fts, get_db, sync_food_fts
from app.models.food import Food, FoodNutrient, FoodPortion
from app.models.log import FoodLog
from app.models.recipe import Recipe
from app.models.user import User
from app.schemas.foods import (
    FoodCreateInput,
    FoodDetail,
    FoodLibraryCounts,
    FoodLibraryOut,
    FoodLibraryScope,
    FoodLibrarySort,
    FoodPortionIn,
    FoodSource,
    FoodSummary,
    FoodUpdateInput,
    NutrientAmount,
)
from app.services.auth import get_current_user
from app.services.images import get_food_image_urls_map
from app.services.nutrients import compute_percent_dv, get_nutrient_map_by_key
from app.services.sharing import get_owner_names_map, get_shared_owner_ids

router = APIRouter(prefix="/foods", tags=["foods"])

SourceGroup = Literal["mine", "shared", "usda", "packaged"]

_PORTION_REFRESH_FIELDS = (
    "serving_size_g",
    "serving_description",
    "package_weight_g",
    "servings_per_package",
    "basis_unit",
    "basis_amount",
)

ALLOWED_USER_CREATE_SOURCES = {"custom", "gemini_label"}

_SOURCE_RANK: dict[str, int] = {
    "usda_foundation": 0,
    "usda_sr_legacy": 1,
    "recipe": 2,
    "custom": 3,
    "gemini_label": 4,
    "open_food_facts": 5,
}

_STOP_WORDS = frozenset({"and", "with", "of", "in", "the", "a", "or", "for", "to"})

_CULINARY_ALIASES: dict[str, str] = {
    "prime rib": '("prime"* AND "rib"*) OR ("beef"* AND "rib"* AND "roast"*)',
    "ribeye": '("ribeye"*) OR ("rib"* AND "eye"*)',
    "rib eye": '("ribeye"*) OR ("rib"* AND "eye"*)',
    "strip steak": '("strip"* AND "steak"*) OR ("beef"* AND "short"* AND "loin"*)',
    "ny strip": '("strip"* AND "steak"*) OR ("beef"* AND "short"* AND "loin"*)',
    "filet mignon": '("filet"* AND "mignon"*) OR ("beef"* AND "tenderloin"*)',
    "ground beef": '("ground"* AND "beef"*) OR ("hamburger"*)',
    "hamburger": '("ground"* AND "beef"*) OR ("hamburger"*)',
    "bell pepper": '("bell"* AND "pepper"*) OR ("peppers"* AND "sweet"*)',
    "green onion": '("green"* AND "onion"*) OR ("onions"* AND "spring"*) OR ("scallion"*)',
    "scallion": '("green"* AND "onion"*) OR ("onions"* AND "spring"*) OR ("scallion"*)',
    "cilantro": '("cilantro"*) OR ("coriander"* AND "leaves"*)',
    "heavy cream": '("heavy"* AND "cream"*) OR ("cream"* AND "fluid"* AND "heavy"*)',
    "mac and cheese": '("mac"* AND "cheese"*) OR ("macaroni"* AND "cheese"*)',
    "mac n cheese": '("mac"* AND "cheese"*) OR ("macaroni"* AND "cheese"*)',
}


def _tokenize(raw_query: str) -> list[str]:
    return re.findall(r"[A-Za-z0-9]+", raw_query.lower())


def _singularize_token(token: str) -> str | None:
    if len(token) <= 3 or token.endswith(("ss", "us", "is")):
        return None
    if len(token) > 4 and token.endswith("ies"):
        return token[:-3] + "y"
    if len(token) > 4 and token.endswith("oes"):
        return token[:-2]
    if len(token) > 4 and token.endswith("es") and token[:-2].endswith(("sh", "ch", "x", "z")):
        return token[:-2]
    if token.endswith("s"):
        return token[:-1]
    return None


def _token_variants(token: str) -> list[str]:
    variants = [token]
    singular = _singularize_token(token)
    if singular and singular != token:
        variants.append(singular)
    return variants


def _token_fts_clause(token: str) -> str:
    variants = _token_variants(token)
    if len(variants) == 1:
        return f'"{variants[0]}"*'
    inner = " OR ".join(f'"{v}"*' for v in variants)
    return f"({inner})"


def _lookup_culinary_alias(tokens: list[str]) -> str | None:
    raw_phrase = " ".join(tokens)
    if raw_phrase in _CULINARY_ALIASES:
        return _CULINARY_ALIASES[raw_phrase]
    singular_phrase = " ".join(_singularize_token(t) or t for t in tokens)
    if singular_phrase in _CULINARY_ALIASES:
        return _CULINARY_ALIASES[singular_phrase]
    return None


def sanitize_fts_query(raw_query: str) -> str:
    """Convert free-text user input into a safe expanded FTS5 MATCH query."""
    tokens = _tokenize(raw_query)
    if not tokens:
        return ""
    alias = _lookup_culinary_alias(tokens)
    if alias is not None:
        return alias
    meaningful = [t for t in tokens if t not in _STOP_WORDS] or tokens
    return " AND ".join(_token_fts_clause(token) for token in meaningful)


def _build_relaxed_or_query(tokens: list[str]) -> str:
    meaningful = [t for t in tokens if t not in _STOP_WORDS]
    if len(meaningful) < 2:
        return ""
    return " OR ".join(_token_fts_clause(token) for token in meaningful)


def _visible_food_condition(user_id: int, shared_owner_ids: list[int]):
    if shared_owner_ids:
        return or_(
            Food.owner_user_id.is_(None),
            Food.owner_user_id == user_id,
            Food.owner_user_id.in_(shared_owner_ids),
        )
    return or_(Food.owner_user_id.is_(None), Food.owner_user_id == user_id)


def _apply_source_group_orm(
    stmt,
    source_group: SourceGroup | None,
    user_id: int,
    shared_owner_ids: list[int],
):
    if source_group == "mine":
        return stmt.where(
            Food.owner_user_id == user_id,
            Food.source.in_(("recipe", "custom", "gemini_label")),
        )
    if source_group == "shared":
        return stmt.where(Food.owner_user_id.in_(shared_owner_ids))
    if source_group == "usda":
        return stmt.where(Food.source.in_(("usda_foundation", "usda_sr_legacy")))
    if source_group == "packaged":
        return stmt.where(Food.source.in_(("open_food_facts", "gemini_label")))
    return stmt


def _source_group_sql_clause(
    source_group: SourceGroup | None,
    shared_owner_ids: list[int],
) -> str:
    if source_group == "mine":
        return "AND f.owner_user_id = :user_id AND f.source IN ('recipe', 'custom', 'gemini_label')"
    if source_group == "shared":
        shared_csv = ", ".join(str(int(uid)) for uid in shared_owner_ids)
        return f"AND f.owner_user_id IN ({shared_csv})"
    if source_group == "usda":
        return "AND f.source IN ('usda_foundation', 'usda_sr_legacy')"
    if source_group == "packaged":
        return "AND f.source IN ('open_food_facts', 'gemini_label')"
    return ""


def _build_food_summaries(
    db: Session,
    foods: list[Food],
    viewer_user_id: int,
    shared_owner_ids: list[int] | None = None,
) -> list[FoodSummary]:
    if not foods:
        return []
    other_owner_ids = {
        int(f.owner_user_id)
        for f in foods
        if f.owner_user_id is not None and f.owner_user_id != viewer_user_id
    }
    owner_names = get_owner_names_map(db, other_owner_ids) if other_owner_ids else {}
    image_urls = get_food_image_urls_map(
        db,
        [int(f.id) for f in foods],
        viewer_user_id,
        shared_owner_ids=shared_owner_ids,
    )
    summaries: list[FoodSummary] = []
    for f in foods:
        summary = FoodSummary.model_validate(f)
        if f.owner_user_id is not None and f.owner_user_id != viewer_user_id:
            summary.owner_name = owner_names.get(int(f.owner_user_id))
        summary.image_url = image_urls.get(int(f.id))
        summaries.append(summary)
    return summaries


def _build_food_detail(
    db: Session,
    food: Food,
    viewer_user_id: int | None = None,
    shared_owner_ids: list[int] | None = None,
) -> FoodDetail:
    micronutrients: list[NutrientAmount] = []
    for fn in sorted(food.nutrient_values, key=lambda item: item.nutrient.name):
        nutrient = fn.nutrient
        micronutrients.append(
            NutrientAmount(
                key=nutrient.key,
                name=nutrient.name,
                unit=nutrient.unit,
                category=nutrient.category,
                amount=round(float(fn.amount_per_basis), 4),
                fda_daily_value=nutrient.fda_daily_value,
                percent_dv=compute_percent_dv(nutrient, fn.amount_per_basis),
            )
        )

    recipe_id: int | None = None
    if food.source == "recipe":
        recipe_id = db.scalar(select(Recipe.id).where(Recipe.food_id == food.id))

    owner_name: str | None = None
    if food.owner_user_id is not None and food.owner_user_id != viewer_user_id:
        owner_name = get_owner_names_map(db, [int(food.owner_user_id)]).get(
            int(food.owner_user_id)
        )

    image_url: str | None = None
    if viewer_user_id is not None:
        image_url = get_food_image_urls_map(
            db,
            [int(food.id)],
            viewer_user_id,
            shared_owner_ids=shared_owner_ids,
        ).get(int(food.id))

    detail = FoodDetail.model_validate(food)
    detail.owner_name = owner_name
    detail.image_url = image_url
    detail.micronutrients = micronutrients
    detail.recipe_id = recipe_id
    return detail


def _load_food_with_relations(db: Session, food_id: int) -> Food | None:
    stmt = (
        select(Food)
        .options(
            selectinload(Food.portions),
            selectinload(Food.nutrient_values).selectinload(FoodNutrient.nutrient),
        )
        .where(Food.id == food_id)
    )
    return db.scalar(stmt)


def _apply_portions(
    db: Session,
    food: Food,
    portions_in: list[FoodPortionIn] | None,
    *,
    auto_defaults: bool,
) -> None:
    has_default = False
    has_package = False

    if portions_in is not None:
        for p in portions_in:
            if p.is_default:
                has_default = True
            if "package" in p.label.lower():
                has_package = True
            db.add(
                FoodPortion(
                    food_id=food.id,
                    label=p.label.strip(),
                    gram_weight=p.gram_weight,
                    serving_multiplier=p.serving_multiplier,
                    is_default=p.is_default,
                )
            )

    if auto_defaults:
        if food.serving_size_g is not None and not has_default:
            db.add(
                FoodPortion(
                    food_id=food.id,
                    label=food.serving_description or "1 serving",
                    gram_weight=food.serving_size_g,
                    serving_multiplier=1.0,
                    is_default=True,
                )
            )
        if food.package_weight_g is not None and not has_package:
            db.add(
                FoodPortion(
                    food_id=food.id,
                    label="1 package",
                    gram_weight=food.package_weight_g,
                    serving_multiplier=food.servings_per_package,
                    is_default=False,
                )
            )


def _apply_micronutrients(
    db: Session,
    food: Food,
    micronutrients_in: dict[str, float] | None,
) -> None:
    if micronutrients_in is None:
        return
    nutrient_map = get_nutrient_map_by_key(db)
    for key, val in micronutrients_in.items():
        nutrient = nutrient_map.get(key)
        if nutrient is None or val is None or val < 0:
            continue
        db.add(
            FoodNutrient(
                food_id=food.id,
                nutrient_id=nutrient.id,
                amount_per_basis=float(val),
            )
        )


def _run_fts_query(
    db: Session,
    match_query: str,
    user_id: int,
    shared_owner_ids: list[int],
    source: FoodSource | None,
    source_group: SourceGroup | None,
):
    params: dict[str, object] = {
        "match_query": match_query,
        "user_id": user_id,
    }
    visibility_clause = "(f.owner_user_id IS NULL OR f.owner_user_id = :user_id"
    if shared_owner_ids:
        shared_csv = ", ".join(str(int(uid)) for uid in shared_owner_ids)
        visibility_clause += f" OR f.owner_user_id IN ({shared_csv})"
    visibility_clause += ")"

    source_clause = ""
    if source is not None:
        source_clause = "AND f.source = :source"
        params["source"] = source
    group_clause = _source_group_sql_clause(source_group, shared_owner_ids)

    sql = text(
        f"""
        SELECT f.id, bm25(foods_fts, 0.0, 10.0, 3.0, 1.0) AS bm25_score
        FROM foods_fts
        JOIN foods f ON f.id = CAST(foods_fts.food_id AS INTEGER)
        WHERE foods_fts MATCH :match_query
          AND f.is_archived = 0
          AND {visibility_clause}
          {source_clause}
          {group_clause}
        ORDER BY bm25(foods_fts, 0.0, 10.0, 3.0, 1.0)
        LIMIT 400
        """
    )
    return db.execute(sql, params).all()


def _search_foods_impl(
    db: Session,
    current_user: User,
    q: str,
    source: FoodSource | None,
    source_group: SourceGroup | None,
    limit: int,
    offset: int,
) -> list[FoodSummary]:
    shared_owner_ids = get_shared_owner_ids(db, current_user.id)
    if source_group == "shared" and not shared_owner_ids:
        return []

    cleaned_q = q.strip()
    if not cleaned_q:
        # Recent logs first (distinct food_id ordered by latest created_at desc)
        recent_stmt = (
            select(FoodLog.food_id, func.max(FoodLog.created_at).label("last_used"))
            .join(Food, Food.id == FoodLog.food_id)
            .where(
                FoodLog.user_id == current_user.id,
                FoodLog.food_id.is_not(None),
                Food.is_archived.is_(False),
                _visible_food_condition(current_user.id, shared_owner_ids),
            )
            .group_by(FoodLog.food_id)
            .order_by(desc("last_used"))
        )
        if source is not None:
            recent_stmt = recent_stmt.where(Food.source == source)
        recent_stmt = _apply_source_group_orm(
            recent_stmt, source_group, current_user.id, shared_owner_ids
        )

        recent_rows = db.execute(recent_stmt.offset(offset).limit(limit)).all()
        if recent_rows:
            ordered_ids = [row.food_id for row in recent_rows]
            foods_by_id = {
                f.id: f
                for f in db.scalars(select(Food).where(Food.id.in_(ordered_ids))).all()
            }
            ordered_foods = [
                foods_by_id[fid] for fid in ordered_ids if fid in foods_by_id
            ]
            return _build_food_summaries(
                db, ordered_foods, current_user.id, shared_owner_ids=shared_owner_ids
            )

        # Fallback to popular starter/visible foods when user has no matching logs yet
        fallback_stmt = select(Food).where(
            Food.is_archived.is_(False),
            _visible_food_condition(current_user.id, shared_owner_ids),
        )
        if source is not None:
            fallback_stmt = fallback_stmt.where(Food.source == source)
        fallback_stmt = _apply_source_group_orm(
            fallback_stmt, source_group, current_user.id, shared_owner_ids
        )
        candidates = db.scalars(fallback_stmt).all()
        candidates_sorted = sorted(
            candidates,
            key=lambda f: (_SOURCE_RANK.get(f.source, 99), f.name.lower()),
        )
        return _build_food_summaries(
            db,
            candidates_sorted[offset : offset + limit],
            current_user.id,
            shared_owner_ids=shared_owner_ids,
        )

    tokens = _tokenize(cleaned_q)
    fts_query = sanitize_fts_query(cleaned_q)
    if not fts_query or not tokens:
        return []

    matches = _run_fts_query(
        db, fts_query, current_user.id, shared_owner_ids, source, source_group
    )
    if not matches:
        relaxed_query = _build_relaxed_or_query(tokens)
        if relaxed_query:
            matches = _run_fts_query(
                db,
                relaxed_query,
                current_user.id,
                shared_owner_ids,
                source,
                source_group,
            )
    if not matches:
        return []

    score_by_id = {int(row.id): float(row.bm25_score) for row in matches}
    foods = db.scalars(select(Food).where(Food.id.in_(score_by_id.keys()))).all()
    q_lower = cleaned_q.lower()
    meaningful_tokens = [t for t in tokens if t not in _STOP_WORDS] or tokens
    variant_groups = [_token_variants(t) for t in meaningful_tokens]

    def _rank_key(food: Food) -> tuple[int, int, int, float, int, str]:
        name_lower = food.name.lower()
        name_words = re.findall(r"[a-z0-9]+", name_lower)
        matched_name_token_count = sum(
            1
            for group in variant_groups
            if any(
                any(word.startswith(variant) for word in name_words)
                for variant in group
            )
        )
        all_tokens_in_name = matched_name_token_count == len(variant_groups)

        if name_lower == q_lower:
            match_tier = 0
        elif name_lower.startswith(q_lower):
            match_tier = 1
        elif q_lower in name_lower:
            match_tier = 2
        elif all_tokens_in_name:
            match_tier = 3
        else:
            match_tier = 4

        source_rank = _SOURCE_RANK.get(food.source, 99)
        return (
            match_tier,
            -matched_name_token_count,
            source_rank,
            score_by_id.get(food.id, 0.0),
            len(food.name),
            name_lower,
        )

    ranked = sorted(foods, key=_rank_key)
    page = ranked[offset : offset + limit]
    return _build_food_summaries(
        db, page, current_user.id, shared_owner_ids=shared_owner_ids
    )


@router.get("/search", response_model=list[FoodSummary])
def search_foods(
    q: str = Query(default=""),
    source: FoodSource | None = Query(default=None),
    source_group: SourceGroup | None = Query(default=None),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[FoodSummary]:
    return _search_foods_impl(db, current_user, q, source, source_group, limit, offset)


@router.get("", response_model=list[FoodSummary])
def list_foods(
    q: str = Query(default=""),
    source: FoodSource | None = Query(default=None),
    source_group: SourceGroup | None = Query(default=None),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[FoodSummary]:
    return _search_foods_impl(db, current_user, q, source, source_group, limit, offset)


@router.get("/library", response_model=FoodLibraryOut)
def get_food_library(
    scope: FoodLibraryScope = Query(default="all"),
    q: str = Query(default=""),
    sort: FoodLibrarySort = Query(default="updated"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FoodLibraryOut:
    shared_owner_ids = get_shared_owner_ids(db, current_user.id)
    user_sources = ("custom", "gemini_label")

    mine_cond = and_(
        Food.owner_user_id == current_user.id,
        Food.source.in_(user_sources),
    )
    shared_cond = (
        and_(
            Food.owner_user_id.in_(shared_owner_ids),
            Food.source.in_(user_sources),
        )
        if shared_owner_ids
        else None
    )
    visible_gemini_owner = (
        or_(
            Food.owner_user_id == current_user.id,
            Food.owner_user_id.in_(shared_owner_ids),
        )
        if shared_owner_ids
        else (Food.owner_user_id == current_user.id)
    )
    scanned_cond = or_(
        Food.source == "open_food_facts",
        and_(Food.source == "gemini_label", visible_gemini_owner),
    )
    all_parts = [mine_cond, Food.source == "open_food_facts"]
    if shared_cond is not None:
        all_parts.append(shared_cond)
    all_cond = or_(*all_parts)

    def _count_for(cond) -> int:
        if cond is None:
            return 0
        return int(
            db.scalar(
                select(func.count(Food.id)).where(
                    Food.is_archived.is_(False),
                    cond,
                )
            )
            or 0
        )

    counts = FoodLibraryCounts(
        all=_count_for(all_cond),
        mine=_count_for(mine_cond),
        shared=_count_for(shared_cond),
        scanned=_count_for(scanned_cond),
    )

    if scope == "mine":
        active_cond = mine_cond
    elif scope == "shared":
        active_cond = shared_cond
    elif scope == "scanned":
        active_cond = scanned_cond
    else:
        active_cond = all_cond

    if active_cond is None:
        return FoodLibraryOut(items=[], total=0, counts=counts)

    filters = [Food.is_archived.is_(False), active_cond]
    cleaned_q = q.strip()
    if cleaned_q:
        pattern = f"%{cleaned_q}%"
        filters.append(
            or_(
                Food.name.ilike(pattern),
                Food.brand.ilike(pattern),
                Food.category.ilike(pattern),
                Food.barcode.ilike(pattern),
            )
        )

    total = int(
        db.scalar(select(func.count(Food.id)).where(*filters)) or 0
    )

    if sort == "created":
        order_by = (Food.created_at.desc(), Food.id.desc())
    elif sort == "name":
        order_by = (func.lower(Food.name).asc(), Food.id.asc())
    else:
        order_by = (Food.updated_at.desc(), Food.id.desc())

    rows = list(
        db.scalars(
            select(Food)
            .where(*filters)
            .order_by(*order_by)
            .offset(offset)
            .limit(limit)
        ).all()
    )
    items = _build_food_summaries(
        db,
        rows,
        current_user.id,
        shared_owner_ids=shared_owner_ids,
    )
    return FoodLibraryOut(items=items, total=total, counts=counts)


@router.get("/{food_id}", response_model=FoodDetail)
def get_food(
    food_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FoodDetail:
    food = _load_food_with_relations(db, food_id)
    if food is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Food not found",
        )
    shared_owner_ids: list[int] | None = None
    if food.owner_user_id is not None and food.owner_user_id != current_user.id:
        shared_owner_ids = get_shared_owner_ids(db, current_user.id)
        if food.owner_user_id not in shared_owner_ids or food.is_archived:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Food not found",
            )
    return _build_food_detail(
        db,
        food,
        viewer_user_id=current_user.id,
        shared_owner_ids=shared_owner_ids,
    )


@router.post("", response_model=FoodDetail, status_code=status.HTTP_201_CREATED)
def create_food(
    payload: FoodCreateInput,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FoodDetail:
    if payload.source not in ALLOWED_USER_CREATE_SOURCES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Source '{payload.source}' is not allowed when creating a food",
        )

    food = Food(
        owner_user_id=current_user.id,
        source=payload.source,
        name=payload.name.strip(),
        brand=payload.brand.strip() if payload.brand else None,
        category=payload.category.strip() if payload.category else None,
        barcode=payload.barcode.strip() if payload.barcode else None,
        basis_unit=payload.basis_unit,
        basis_amount=payload.basis_amount,
        serving_size_g=payload.serving_size_g,
        serving_description=payload.serving_description,
        package_weight_g=payload.package_weight_g,
        servings_per_package=payload.servings_per_package,
        calories_kcal=payload.calories_kcal,
        protein_g=payload.protein_g,
        carbs_g=payload.carbs_g,
        fat_g=payload.fat_g,
        fiber_g=payload.fiber_g,
        sugar_g=payload.sugar_g,
        added_sugar_g=payload.added_sugar_g,
        saturated_fat_g=payload.saturated_fat_g,
        trans_fat_g=payload.trans_fat_g,
        cholesterol_mg=payload.cholesterol_mg,
        sodium_mg=payload.sodium_mg,
        is_archived=False,
    )
    db.add(food)
    db.flush()

    _apply_portions(db, food, payload.portions, auto_defaults=True)
    _apply_micronutrients(db, food, payload.micronutrients)
    sync_food_fts(db, food)
    db.commit()

    created = _load_food_with_relations(db, food.id)
    assert created is not None
    return _build_food_detail(db, created, viewer_user_id=current_user.id)


@router.put("/{food_id}", response_model=FoodDetail)
def update_food(
    food_id: int,
    payload: FoodUpdateInput,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FoodDetail:
    food = _load_food_with_relations(db, food_id)
    if food is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Food not found",
        )
    if food.owner_user_id is None:
        if not current_user.is_admin:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only administrators can edit shared foods",
            )
    elif food.owner_user_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to edit this food",
        )

    if (
        payload.source is not None
        and food.owner_user_id is not None
        and payload.source not in ALLOWED_USER_CREATE_SOURCES
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Source '{payload.source}' is not allowed when updating a user-owned food",
        )

    update_data = payload.model_dump(
        exclude_unset=True,
        exclude={"portions", "micronutrients"},
    )
    serving_or_package_changed = False
    for field_name, field_value in update_data.items():
        if field_name in ("name", "brand", "category", "barcode") and isinstance(
            field_value, str
        ):
            field_value = field_value.strip() or None
            if field_name == "name" and field_value is None:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Food name must not be empty",
                )
        if field_name in _PORTION_REFRESH_FIELDS and getattr(food, field_name) != field_value:
            serving_or_package_changed = True
        setattr(food, field_name, field_value)

    if payload.portions is not None:
        food.portions.clear()
        db.flush()
        _apply_portions(db, food, payload.portions, auto_defaults=False)
    elif serving_or_package_changed:
        default_portions = [p for p in food.portions if p.is_default]
        package_portions = [
            p
            for p in food.portions
            if not p.is_default and "package" in p.label.lower()
        ]
        if food.serving_size_g is not None:
            if default_portions:
                target = default_portions[0]
                target.label = food.serving_description or "1 serving"
                target.gram_weight = food.serving_size_g
                target.serving_multiplier = 1.0
                target.is_default = True
                for extra in default_portions[1:]:
                    food.portions.remove(extra)
            else:
                db.add(
                    FoodPortion(
                        food_id=food.id,
                        label=food.serving_description or "1 serving",
                        gram_weight=food.serving_size_g,
                        serving_multiplier=1.0,
                        is_default=True,
                    )
                )
        else:
            for extra in default_portions:
                food.portions.remove(extra)

        if food.package_weight_g is not None:
            if package_portions:
                target = package_portions[0]
                target.label = "1 package"
                target.gram_weight = food.package_weight_g
                target.serving_multiplier = food.servings_per_package
                target.is_default = False
                for extra in package_portions[1:]:
                    food.portions.remove(extra)
            else:
                db.add(
                    FoodPortion(
                        food_id=food.id,
                        label="1 package",
                        gram_weight=food.package_weight_g,
                        serving_multiplier=food.servings_per_package,
                        is_default=False,
                    )
                )
        else:
            for extra in package_portions:
                food.portions.remove(extra)

    if payload.micronutrients is not None:
        food.nutrient_values.clear()
        db.flush()
        _apply_micronutrients(db, food, payload.micronutrients)

    sync_food_fts(db, food)
    db.commit()

    updated = _load_food_with_relations(db, food.id)
    assert updated is not None
    return _build_food_detail(db, updated, viewer_user_id=current_user.id)


@router.delete("/{food_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_food(
    food_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    food = db.get(Food, food_id)
    if food is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Food not found",
        )
    if food.owner_user_id is None:
        if not current_user.is_admin:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only administrators can archive shared foods",
            )
    elif food.owner_user_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to archive this food",
        )

    food.is_archived = True
    delete_food_fts(db, food.id)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
