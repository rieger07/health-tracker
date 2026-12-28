# Ration

Ration is a self-hosted, multi-user calorie, macro, and micronutrient tracker.

## Features

- Search USDA whole foods with full-text search.
- Scan UPC barcodes using Open Food Facts lookup.
- Parse nutrition label photos with optional Gemini OCR.
- Build fractional recipes from existing foods and ingredients.
- Log entries in a meal-slot diary.
- Copy entries from the previous day with one action.
- Track body weight trends over time.
- Manage separate accounts with multi-user authentication.

## Quick Start (Docker Compose)

1. Copy the example environment file:

   ```bash
   cp .env.example .env
   ```

2. Generate a session secret and set `SECRET_KEY` in `.env`:

   ```bash
   openssl rand -hex 32
   ```

3. Create the host data directory owned by container UID `1000` (if your UID differs):

   ```bash
   mkdir -p data && sudo chown 1000:1000 data
   ```

4. Pull and start the container:

   ```bash
   docker compose pull && docker compose up -d
   ```

5. Check container health:

   ```bash
   curl http://127.0.0.1:8000/api/health
   ```

The first account can be registered in the web UI, or created with the CLI:

```bash
docker compose exec ration ration create-admin --email you@example.com --password "strong-password"
```

## GHCR Images & Updates

GitHub Actions builds and publishes multi-arch images (`linux/amd64`, `linux/arm64`) to GHCR on pushes to `main` and `v*.*.*` tags via [.github/workflows/ci-publish.yml](.github/workflows/ci-publish.yml).

- **Private packages:** Run `docker login ghcr.io` on the VPS with a GitHub PAT that has `read:packages`, or mark the package public in GitHub package settings.
- **Update on the VPS:**

  ```bash
  docker compose pull && docker compose up -d
  ```

- **Build locally instead of pulling:**

  ```bash
  docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
  ```

## Nginx Proxy Manager Setup

Ration runs behind Nginx Proxy Manager (NPM) and does not bundle a TLS container.
Uvicorn runs with `--proxy-headers --forwarded-allow-ips="*"` so HTTPS scheme detection works automatically.

1. In NPM, add a new Proxy Host:
   - **Domain Names:** `ration.ironcladsystems.dev` or `ration.rieger.page`
   - **Scheme:** `http`
   - **Forward Hostname / IP:** your Docker host IP, or `ration` if attached to the NPM Docker network
   - **Forward Port:** `8000` (or the `RATION_PORT` value if forwarding to the host IP)
2. Open the **SSL** tab:
   - Select your wildcard or Let's Encrypt certificate.
   - Enable **Force SSL**.
   - Enable **HTTP/2 Support**.
3. Save the proxy host.

> HTTPS is required on mobile browsers to grant camera access for barcode scanning.
> HTTPS also lets Ration automatically set the `Secure` attribute on session cookies when `COOKIE_SECURE` is unset.

To connect Ration directly to an existing NPM Docker network, uncomment the `networks` sections in [docker-compose.yml](docker-compose.yml) and set the external network name.

## USDA FoodData Central Import

Ration seeds canonical nutrients and starter foods automatically on startup.
To import the full USDA Foundation and SR Legacy datasets, use either method:

- **Admin UI:** Sign in as an admin user and click the USDA import button.
- **CLI:** Run the import command inside the container:

  ```bash
  docker compose exec ration ration import-usda
  ```

To import from a local USDA JSON or ZIP file instead of downloading from FoodData Central:

```bash
docker compose exec ration ration import-usda --file /app/data/foundation.json --source usda_foundation
```

## Optional Gemini OCR Setup

To enable nutrition label photo OCR:

1. Create a Gemini API key in Google AI Studio.
2. Set `GEMINI_API_KEY` in `.env`.
3. Optionally change `GEMINI_MODEL` (default: `gemini-2.5-flash`).
4. Recreate the container:

   ```bash
   docker compose up -d
   ```

If `GEMINI_API_KEY` is empty, OCR scanning stays disabled and all other features work normally.

## Configuration Reference

| Variable | Default | Description |
| --- | --- | --- |
| `SECRET_KEY` | insecure dev default | Signing key for session JWT cookies. Always set this in production. |
| `GEMINI_API_KEY` | empty | Optional Gemini API key for nutrition label OCR. |
| `GEMINI_MODEL` | `gemini-2.5-flash` | Gemini model used for label OCR. |
| `ALLOW_REGISTRATION` | `true` | Allow new users to register accounts. |
| `OFF_USER_AGENT` | `Ration/1.0 (self-hosted)` | User-Agent header sent to Open Food Facts. |
| `COOKIE_SECURE` | auto (`request.url.scheme == "https"`) | Force session cookie `Secure` flag (`true` or `false`). Uncomment in `docker-compose.yml` if set. |
| `RATION_IMAGE` | `ghcr.io/rieger07/health-tracker:latest` | Container image pulled by `docker-compose.yml`. |
| `RATION_PORT` | `8000` | Host port mapped to container port `8000`. |
| `DATABASE_PATH` | `/app/data/health_tracker.db` | SQLite database path inside the container. |
| `FRONTEND_DIST_DIR` | `/app/frontend/dist` | Built frontend directory served by FastAPI. |

## Local Development

### Backend

```bash
cd backend
uv sync
uv run uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Run backend tests:

```bash
cd backend
uv run pytest
```

### Frontend

```bash
cd frontend
npm install
npm run dev
```

The Vite dev server runs on port `5173` and proxies `/api` requests to `http://localhost:8000`.

Run frontend checks:

```bash
cd frontend
npm run typecheck
npm run test
npm run build
```
