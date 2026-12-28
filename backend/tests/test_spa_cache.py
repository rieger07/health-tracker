from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.config import settings
from app.main import _mount_frontend


def test_spa_and_asset_cache_headers(tmp_path: Path, monkeypatch) -> None:
    assets_dir = tmp_path / "assets"
    assets_dir.mkdir(parents=True)

    (tmp_path / "index.html").write_text("<html><body>Ration</body></html>", encoding="utf-8")
    (tmp_path / "sw.js").write_text("// sw", encoding="utf-8")
    (tmp_path / "registerSW.js").write_text("// register", encoding="utf-8")
    (tmp_path / "manifest.webmanifest").write_text('{"name":"Ration"}', encoding="utf-8")
    (tmp_path / "workbox-abc123.js").write_text("// workbox", encoding="utf-8")
    (tmp_path / "favicon.svg").write_text("<svg></svg>", encoding="utf-8")
    (assets_dir / "index-HASH.js").write_text("console.log('app');", encoding="utf-8")

    monkeypatch.setattr(settings, "FRONTEND_DIST_DIR", str(tmp_path))
    test_app = FastAPI()
    _mount_frontend(test_app)

    with TestClient(test_app) as client:
        for path in (
            "/",
            "/progress",
            "/sw.js",
            "/registerSW.js",
            "/manifest.webmanifest",
            "/workbox-abc123.js",
        ):
            resp = client.get(path)
            assert resp.status_code == 200, path
            assert (
                resp.headers["cache-control"]
                == "no-cache, no-store, must-revalidate"
            ), path
            assert resp.headers["pragma"] == "no-cache", path
            assert resp.headers["expires"] == "0", path

        asset_resp = client.get("/assets/index-HASH.js")
        assert asset_resp.status_code == 200
        assert (
            asset_resp.headers["cache-control"]
            == "public, max-age=31536000, immutable"
        )

        api_resp = client.get("/api/nonexistent")
        assert api_resp.status_code == 404
