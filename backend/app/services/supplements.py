from __future__ import annotations

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.models.food import Food, FoodNutrient
from app.models.log import FoodLog, UserSupplementStackItem
from app.models.user import User
from app.schemas.diary import FoodLogCreateIn, FoodLogEntry, UnitType
from app.schemas.supplements import (
    SupplementStackItemIn,
    SupplementStackItemOut,
    SupplementStackLogIn,
    SupplementStackLogOut,
)
from app.services.diary import create_food_log
from app.services.images import get_food_image_urls_map
from app.services.nutrients import (
    compute_percent_for_dv,
    get_effective_daily_value,
    resolve_user_dri_context,
)
from app.services.recipes import (
    format_quantity,
    get_accessible_food,
    resolve_food_unit,
)
from app.services.sharing import get_shared_owner_ids


def _resolve_stack_item_unit(
    db: Session,
    food: Food,
    item: UserSupplementStackItem,
) -> tuple[float, UnitType, int | None, float, str]:
    """Resolve stored stack unit, falling back safely if a portion was deleted."""
    try:
        _g, factor, label = resolve_food_unit(
            db, food, item.quantity, item.unit_type, item.portion_id
        )
        return item.quantity, item.unit_type, item.portion_id, factor, label  # type: ignore[return-value]
    except HTTPException:
        pass

    fallbacks: list[tuple[float, UnitType, int | None]] = []
    if food.basis_unit == "serving" or (food.serving_size_g and food.serving_size_g > 0):
        fallbacks.append((item.quantity, "serving", None))
    if food.basis_unit == "g":
        fallbacks.append((item.quantity, "g", None))

    for qty, unit_type, portion_id in fallbacks:
        try:
            _g, factor, label = resolve_food_unit(db, food, qty, unit_type, portion_id)
            return qty, unit_type, portion_id, factor, label
        except HTTPException:
            continue

    return (
        item.quantity,
        item.unit_type,  # type: ignore[return-value]
        None,
        float(item.quantity),
        f"{format_quantity(item.quantity)} {item.unit_type}",
    )


def _compute_top_nutrients(
    food: Food,
    basis_factor: float,
    sex: str = "unspecified",
    age: int | None = None,
) -> tuple[int, list[str]]:
    scored: list[tuple[float, float, str, str]] = []
    for fn in food.nutrient_values:
        nutrient = fn.nutrient
        if nutrient is None:
            continue
        scaled = float(fn.amount_per_basis or 0.0) * basis_factor
        if scaled <= 0:
            continue
        effective_dv = get_effective_daily_value(nutrient, sex, age)
        pct_dv = compute_percent_for_dv(scaled, effective_dv)
        if pct_dv is not None:
            label = f"{nutrient.name} {round(pct_dv)}% DV"
            sort_pct = float(pct_dv)
        else:
            label = f"{nutrient.name} {scaled:g} {nutrient.unit}"
            sort_pct = -1.0
        scored.append((sort_pct, scaled, nutrient.name.lower(), label))

    scored.sort(key=lambda row: (-row[0], -row[1], row[2]))
    return len(scored), [row[3] for row in scored[:3]]


def _serialize_stack_item(
    db: Session,
    item: UserSupplementStackItem,
    food: Food,
    image_url: str | None,
    sex: str = "unspecified",
    age: int | None = None,
) -> SupplementStackItemOut:
    qty, unit_type, portion_id, factor, unit_label = _resolve_stack_item_unit(
        db, food, item
    )
    calories = round(float(food.calories_kcal or 0.0) * factor, 1)
    micro_count, top_nutrients = _compute_top_nutrients(food, factor, sex=sex, age=age)
    return SupplementStackItemOut(
        id=item.id,
        food_id=food.id,
        food_name=food.name,
        brand=food.brand,
        image_url=image_url,
        quantity=qty,
        unit_type=unit_type,
        portion_id=portion_id,
        unit_label=unit_label,
        calories_kcal=calories,
        micronutrient_count=micro_count,
        top_nutrients=top_nutrients,
    )


def _load_accessible_foods_map(
    db: Session,
    food_ids: list[int],
    user: User,
    shared_owner_ids: set[int],
) -> dict[int, Food]:
    if not food_ids:
        return {}
    foods = db.scalars(
        select(Food)
        .options(
            selectinload(Food.portions),
            selectinload(Food.nutrient_values).selectinload(FoodNutrient.nutrient),
        )
        .where(Food.id.in_(food_ids), Food.is_archived.is_(False))
    ).all()
    result: dict[int, Food] = {}
    for food in foods:
        if (
            food.owner_user_id is None
            or food.owner_user_id == user.id
            or food.owner_user_id in shared_owner_ids
        ):
            result[food.id] = food
    return result


def list_supplement_stack(db: Session, user: User) -> list[SupplementStackItemOut]:
    items = list(
        db.scalars(
            select(UserSupplementStackItem)
            .where(UserSupplementStackItem.user_id == user.id)
            .order_by(
                UserSupplementStackItem.sort_order.asc(),
                UserSupplementStackItem.id.asc(),
            )
        )
    )
    if not items:
        return []

    shared_owner_ids = get_shared_owner_ids(db, user.id)
    shared_set = set(shared_owner_ids)
    foods_map = _load_accessible_foods_map(
        db, [i.food_id for i in items], user, shared_set
    )
    image_urls = get_food_image_urls_map(
        db, list(foods_map.keys()), user.id, shared_owner_ids=shared_owner_ids
    )
    sex, age, _dri_basis, _dri_label = resolve_user_dri_context(db, user.id)

    out: list[SupplementStackItemOut] = []
    for item in items:
        food = foods_map.get(item.food_id)
        if food is None:
            continue
        out.append(
            _serialize_stack_item(
                db, item, food, image_urls.get(food.id), sex=sex, age=age
            )
        )
    return out


def upsert_supplement_stack_item(
    db: Session,
    user: User,
    payload: SupplementStackItemIn,
) -> SupplementStackItemOut:
    shared_owner_ids = get_shared_owner_ids(db, user.id)
    food = get_accessible_food(
        db,
        payload.food_id,
        user,
        reject_archived=True,
        shared_owner_ids=set(shared_owner_ids),
    )
    # Validate requested unit/portion up front.
    resolve_food_unit(db, food, payload.quantity, payload.unit_type, payload.portion_id)

    existing = db.scalar(
        select(UserSupplementStackItem).where(
            UserSupplementStackItem.user_id == user.id,
            UserSupplementStackItem.food_id == food.id,
        )
    )
    portion_id = payload.portion_id if payload.unit_type == "portion" else None

    if existing is None:
        max_sort = db.scalar(
            select(func.max(UserSupplementStackItem.sort_order)).where(
                UserSupplementStackItem.user_id == user.id
            )
        )
        existing = UserSupplementStackItem(
            user_id=user.id,
            food_id=food.id,
            quantity=payload.quantity,
            unit_type=payload.unit_type,
            portion_id=portion_id,
            sort_order=(int(max_sort) + 1) if max_sort is not None else 0,
        )
        db.add(existing)
    else:
        existing.quantity = payload.quantity
        existing.unit_type = payload.unit_type
        existing.portion_id = portion_id

    db.commit()
    db.refresh(existing)

    image_urls = get_food_image_urls_map(
        db, [food.id], user.id, shared_owner_ids=shared_owner_ids
    )
    sex, age, _dri_basis, _dri_label = resolve_user_dri_context(db, user.id)
    return _serialize_stack_item(
        db, existing, food, image_urls.get(food.id), sex=sex, age=age
    )


def delete_supplement_stack_item(
    db: Session,
    user: User,
    item_id: int,
) -> None:
    item = db.get(UserSupplementStackItem, item_id)
    if item is None or item.user_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Supplement stack item not found",
        )
    db.delete(item)
    db.commit()


def log_supplement_stack(
    db: Session,
    user: User,
    payload: SupplementStackLogIn,
) -> SupplementStackLogOut:
    items = list(
        db.scalars(
            select(UserSupplementStackItem)
            .where(UserSupplementStackItem.user_id == user.id)
            .order_by(
                UserSupplementStackItem.sort_order.asc(),
                UserSupplementStackItem.id.asc(),
            )
        )
    )
    if not items:
        return SupplementStackLogOut(logged_count=0, skipped_count=0, entries=[])

    shared_set = set(get_shared_owner_ids(db, user.id))
    foods_map = _load_accessible_foods_map(
        db, [i.food_id for i in items], user, shared_set
    )

    already_logged: set[int] = set()
    if payload.skip_already_logged:
        already_logged = {
            int(fid)
            for fid in db.scalars(
                select(FoodLog.food_id).where(
                    FoodLog.user_id == user.id,
                    FoodLog.log_date == payload.log_date,
                    FoodLog.meal_slot == "supplement",
                    FoodLog.food_id.is_not(None),
                )
            ).all()
            if fid is not None
        }

    entries: list[FoodLogEntry] = []
    skipped_count = 0
    for item in items:
        food = foods_map.get(item.food_id)
        if food is None:
            continue
        if payload.skip_already_logged and food.id in already_logged:
            skipped_count += 1
            continue

        qty, unit_type, portion_id, _factor, _label = _resolve_stack_item_unit(
            db, food, item
        )
        entry = create_food_log(
            db,
            user,
            FoodLogCreateIn(
                log_date=payload.log_date,
                meal_slot="supplement",
                food_id=food.id,
                quantity=qty,
                unit_type=unit_type,
                portion_id=portion_id,
            ),
        )
        entries.append(entry)
        already_logged.add(food.id)

    return SupplementStackLogOut(
        logged_count=len(entries),
        skipped_count=skipped_count,
        entries=entries,
    )
