from __future__ import annotations

from pathlib import Path

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import inspect, text
from sqlalchemy.orm import Session

from app.database import create_engine_for_path
from app.models.food import Food
from app.models.recipe import Recipe, RecipeTag
from app.services.images import (
    MAX_FOOD_IMAGE_BYTES,
    detect_image_type,
    get_food_image_urls_map,
    get_images_dir,
)

JPEG_BYTES = b"\xff\xd8\xff\xe0" + b"\x00" * 32
PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
WEBP_BYTES = b"RIFF\x24\x00\x00\x00WEBP" + b"\x00" * 24


def _register(client: TestClient, email: str, name: str) -> dict:
    resp = client.post(
        "/api/auth/register",
        json={"email": email, "display_name": name, "password": "strongpassword123"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def _login(client: TestClient, email: str) -> dict:
    resp = client.post(
        "/api/auth/login",
        json={"email": email, "password": "strongpassword123"},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_detect_image_type() -> None:
    assert detect_image_type(JPEG_BYTES) == ("image/jpeg", "jpg")
    assert detect_image_type(PNG_BYTES) == ("image/png", "png")
    assert detect_image_type(WEBP_BYTES) == ("image/webp", "webp")
    assert detect_image_type(b"GIF89a" + b"\x00" * 20) is None
    assert detect_image_type(b"") is None


def test_upload_replace_serve_delete_and_validation(
    client: TestClient,
    db_session: Session,
) -> None:
    _register(client, "owner@example.com", "Owner")

    food = Food(
        owner_user_id=None,
        source="usda_foundation",
        name="Banana",
        calories_kcal=89.0,
        protein_g=1.1,
        carbs_g=22.8,
        fat_g=0.3,
    )
    db_session.add(food)
    db_session.commit()
    db_session.refresh(food)

    images_dir = get_images_dir(db_session)

    # Invalid magic bytes -> 400
    bad = client.post(
        f"/api/foods/{food.id}/image",
        files={"image": ("fake.jpg", b"not an image", "image/jpeg")},
    )
    assert bad.status_code == 400

    # Oversized > 5 MB -> 413
    too_big = client.post(
        f"/api/foods/{food.id}/image",
        files={"image": ("big.jpg", b"\xff\xd8\xff" + b"a" * MAX_FOOD_IMAGE_BYTES, "image/jpeg")},
    )
    assert too_big.status_code == 413

    # Upload JPEG, PNG, WebP replacing previous file each time
    filenames: list[str] = []
    for data, expected_ext, expected_ct in (
        (JPEG_BYTES, ".jpg", "image/jpeg"),
        (PNG_BYTES, ".png", "image/png"),
        (WEBP_BYTES, ".webp", "image/webp"),
    ):
        resp = client.post(
            f"/api/foods/{food.id}/image",
            files={"image": (f"thumb{expected_ext}", data, expected_ct)},
        )
        assert resp.status_code == 200, resp.text
        url = resp.json()["image_url"]
        assert url.startswith("/api/images/")
        assert url.endswith(expected_ext)
        filename = url.rsplit("/", 1)[-1]
        filenames.append(filename)

        fetched = client.get(url)
        assert fetched.status_code == 200
        assert fetched.headers["content-type"] == expected_ct
        assert "immutable" in fetched.headers["cache-control"]
        assert fetched.content == data

    # Old files were removed on replace; only latest remains
    assert not (images_dir / filenames[0]).exists()
    assert not (images_dir / filenames[1]).exists()
    assert (images_dir / filenames[2]).exists()

    # Path traversal and invalid filenames return 404
    assert client.get("/api/images/../secret.txt").status_code == 404
    assert client.get("/api/images/not-a-valid-name.jpg").status_code == 404

    # Delete removes DB row and disk file
    deleted = client.delete(f"/api/foods/{food.id}/image")
    assert deleted.status_code == 204
    assert not (images_dir / filenames[2]).exists()
    assert client.get(f"/api/images/{filenames[2]}").status_code == 404


def test_per_user_usda_thumbnails_and_sharing_rules(
    client: TestClient,
    db_session: Session,
) -> None:
    alice = _register(client, "alice@example.com", "Alice")
    bob = _register(client, "bob@example.com", "Bob")

    # Shared USDA food
    usda_food = Food(
        owner_user_id=None,
        source="usda_foundation",
        name="Avocado",
        calories_kcal=160.0,
        protein_g=2.0,
        carbs_g=8.5,
        fat_g=14.7,
    )
    # Alice's recipe food
    recipe_food = Food(
        owner_user_id=alice["id"],
        source="recipe",
        name="Alice Chili",
        basis_unit="serving",
        basis_amount=1.0,
        calories_kcal=350.0,
        protein_g=25.0,
        carbs_g=30.0,
        fat_g=12.0,
    )
    db_session.add_all([usda_food, recipe_food])
    db_session.flush()
    recipe = Recipe(
        food_id=recipe_food.id,
        owner_user_id=alice["id"],
        servings_yield=4.0,
    )
    db_session.add(recipe)
    db_session.commit()

    # Alice uploads thumbnails for both USDA food and her recipe
    _login(client, "alice@example.com")
    alice_share = client.put(f"/api/sharing/{bob['id']}", json={"enabled": True})
    assert alice_share.status_code == 200

    alice_usda_url = client.post(
        f"/api/foods/{usda_food.id}/image",
        files={"image": ("a.jpg", JPEG_BYTES, "image/jpeg")},
    ).json()["image_url"]
    alice_recipe_url = client.post(
        f"/api/foods/{recipe_food.id}/image",
        files={"image": ("r.png", PNG_BYTES, "image/png")},
    ).json()["image_url"]

    # Bob inherits Alice's thumbnails via sharing
    _login(client, "bob@example.com")
    inherited = get_food_image_urls_map(
        db_session, [usda_food.id, recipe_food.id], bob["id"]
    )
    assert inherited[usda_food.id] == alice_usda_url
    assert inherited[recipe_food.id] == alice_recipe_url

    # Bob cannot replace Alice's recipe photo -> 403
    forbidden = client.post(
        f"/api/foods/{recipe_food.id}/image",
        files={"image": ("b.jpg", JPEG_BYTES, "image/jpeg")},
    )
    assert forbidden.status_code == 403

    # Bob can set his own personal thumbnail on the USDA food without overwriting Alice's
    bob_usda_url = client.post(
        f"/api/foods/{usda_food.id}/image",
        files={"image": ("b.webp", WEBP_BYTES, "image/webp")},
    ).json()["image_url"]
    assert bob_usda_url != alice_usda_url

    bob_map = get_food_image_urls_map(db_session, [usda_food.id], bob["id"])
    alice_map = get_food_image_urls_map(db_session, [usda_food.id], alice["id"])
    assert bob_map[usda_food.id] == bob_usda_url
    assert alice_map[usda_food.id] == alice_usda_url

    # Unauthenticated image fetch -> 401
    client.post("/api/auth/logout")
    assert client.get(alice_usda_url).status_code == 401


def test_recipe_tags_relationship_and_alembic_0004_round_trip(
    db_session: Session,
    tmp_path: Path,
) -> None:
    from app.models.user import User

    user = User(
        email="tagger@example.com",
        display_name="Tagger",
        password_hash="hash",
    )
    food = Food(
        source="recipe",
        name="Tagged Soup",
        basis_unit="serving",
        basis_amount=1.0,
    )
    db_session.add_all([user, food])
    db_session.flush()
    recipe = Recipe(food_id=food.id, owner_user_id=user.id, servings_yield=2.0)
    db_session.add(recipe)
    db_session.flush()
    db_session.add_all(
        [
            RecipeTag(recipe_id=recipe.id, tag="quick"),
            RecipeTag(recipe_id=recipe.id, tag="dinner"),
        ]
    )
    db_session.commit()
    db_session.refresh(recipe)
    assert [t.tag for t in recipe.tags] == ["dinner", "quick"]

    # Alembic 0003 -> 0004 -> 0003 -> 0004 round-trip
    db_path = tmp_path / "alembic_0004.db"
    backend_dir = Path(__file__).resolve().parents[1]
    alembic_cfg = Config(str(backend_dir / "alembic.ini"))
    alembic_cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    alembic_cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path.as_posix()}")

    command.upgrade(alembic_cfg, "0003_user_carb_settings")
    engine = create_engine_for_path(db_path)
    try:
        tables = set(inspect(engine).get_table_names())
        assert "food_images" not in tables
        assert "recipe_tags" not in tables

        command.upgrade(alembic_cfg, "0004_recipe_tags_and_food_images")
        tables = set(inspect(engine).get_table_names())
        assert "food_images" in tables
        assert "recipe_tags" in tables
        assert {
            i["name"] for i in inspect(engine).get_indexes("food_images")
        } >= {"ix_food_images_food_id", "ix_food_images_owner_user_id"}
        assert {
            i["name"] for i in inspect(engine).get_indexes("recipe_tags")
        } >= {"ix_recipe_tags_recipe_id", "ix_recipe_tags_tag"}

        command.downgrade(alembic_cfg, "0003_user_carb_settings")
        tables = set(inspect(engine).get_table_names())
        assert "food_images" not in tables
        assert "recipe_tags" not in tables

        command.upgrade(alembic_cfg, "0004_recipe_tags_and_food_images")
        tables = set(inspect(engine).get_table_names())
        assert "food_images" in tables
        assert "recipe_tags" in tables
        with engine.begin() as conn:
            assert conn.execute(text("SELECT COUNT(*) FROM food_images")).scalar() == 0
    finally:
        engine.dispose()
