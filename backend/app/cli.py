from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from sqlalchemy import select

from app.database import SessionLocal, init_db
from app.models.user import User
from app.services.auth import hash_password
from app.services.nutrients import seed_canonical_nutrients
from app.services.usda_import import (
    import_usda_from_web,
    import_usda_json_file,
    seed_starter_foods,
)


def _cmd_init_db(_args: argparse.Namespace) -> int:
    init_db()
    with SessionLocal() as db:
        inserted = seed_canonical_nutrients(db)
    print(f"Database initialized. Canonical nutrients added: {inserted}.")
    return 0


def _cmd_seed_starter(_args: argparse.Namespace) -> int:
    init_db()
    with SessionLocal() as db:
        nutrients_added = seed_canonical_nutrients(db)
        foods_added = seed_starter_foods(db)
    print(
        f"Starter seed complete. Nutrients added: {nutrients_added}, foods added: {foods_added}."
    )
    return 0


def _cmd_import_usda(args: argparse.Namespace) -> int:
    init_db()
    progress_json = bool(args.progress_json)
    if progress_json:
        try:
            os.nice(10)
        except OSError:
            pass

    def _emit_json(event: dict) -> None:
        print(json.dumps(event), flush=True)

    if args.file:
        path = Path(args.file).expanduser().resolve()
        source = args.source or "usda_sr_legacy"
        try:
            with SessionLocal() as db:
                if progress_json:
                    def _on_progress(processed: int, total: int | None) -> None:
                        msg = (
                            f"Importing {source} ({processed} foods)..."
                            if total is None
                            else f"Importing {source} ({processed}/{total})..."
                        )
                        _emit_json(
                            {
                                "state": "running",
                                "message": msg,
                                "imported_count": processed,
                            }
                        )

                    count = import_usda_json_file(
                        db,
                        path,
                        source=source,
                        progress_callback=_on_progress,
                    )
                else:
                    count = import_usda_json_file(db, path, source=source)
        except Exception as exc:
            if progress_json:
                _emit_json(
                    {
                        "state": "error",
                        "message": f"USDA import failed: {exc}",
                        "imported_count": 0,
                    }
                )
                return 1
            raise

        if progress_json:
            _emit_json(
                {
                    "state": "completed",
                    "message": f"Imported {count} USDA foods.",
                    "imported_count": count,
                }
            )
        else:
            print(f"Imported/updated {count} foods from {path} ({source}).")
    else:
        if progress_json:
            try:
                import_usda_from_web(SessionLocal, progress_emitter=_emit_json)
            except Exception:
                return 1
        else:
            count = import_usda_from_web(SessionLocal)
            print(f"Imported/updated {count} USDA foods from FoodData Central.")
    return 0


def _cmd_create_admin(args: argparse.Namespace) -> int:
    init_db()
    email = args.email.strip().lower()
    display_name = (args.name or email.split("@", 1)[0]).strip()
    if len(args.password) < 8:
        print("Error: password must be at least 8 characters.", file=sys.stderr)
        return 1

    with SessionLocal() as db:
        user = db.scalar(select(User).where(User.email == email))
        if user is None:
            user = User(
                email=email,
                display_name=display_name,
                password_hash=hash_password(args.password),
                is_admin=True,
                unit_system="imperial",
            )
            db.add(user)
            db.commit()
            print(f"Created admin user: {email}")
        else:
            user.is_admin = True
            user.password_hash = hash_password(args.password)
            if args.name:
                user.display_name = display_name
            db.commit()
            print(f"Updated existing user as admin: {email}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="ration", description="Ration CLI tools")
    subparsers = parser.add_subparsers(dest="command", required=True)

    p_init = subparsers.add_parser("init-db", help="Initialize database schema")
    p_init.set_defaults(func=_cmd_init_db)

    p_seed = subparsers.add_parser(
        "seed-starter", help="Seed canonical nutrients and starter USDA foods"
    )
    p_seed.set_defaults(func=_cmd_seed_starter)

    p_import = subparsers.add_parser(
        "import-usda", help="Import USDA Foundation / SR Legacy foods"
    )
    p_import.add_argument("--file", type=str, default=None, help="Local JSON or ZIP path")
    p_import.add_argument(
        "--source",
        choices=("usda_foundation", "usda_sr_legacy"),
        default=None,
        help="USDA source tag when importing from file",
    )
    p_import.add_argument(
        "--progress-json",
        action="store_true",
        help="Emit newline-delimited JSON progress events on stdout",
    )
    p_import.set_defaults(func=_cmd_import_usda)

    p_admin = subparsers.add_parser("create-admin", help="Create or promote admin user")
    p_admin.add_argument("--email", required=True, help="Admin email address")
    p_admin.add_argument("--password", required=True, help="Admin password (min 8 chars)")
    p_admin.add_argument("--name", default=None, help="Display name")
    p_admin.set_defaults(func=_cmd_create_admin)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
