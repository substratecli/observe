# Substrate Observe

Open-source observability dashboard for **LiteLLM-proxy-managed LLM usage** in agentic
development workflows (Claude Code, GitHub Copilot CLI, Cursor, etc.).

```
LiteLLM Proxy → /metrics → Prometheus → Go backend (thin proxy) → React SPA dashboard
```

- **Backend:** Go single binary (`net/http` + `pgx/v5`), serves the SPA and proxies Prometheus.
- **Frontend:** React 18 + Vite + TypeScript + visx charts (dark "Substrate" design system).
- **Storage:** Prometheus (metrics) + PostgreSQL (dashboard config & saved queries).
- **Deploy:** Docker Compose — `prometheus`, `postgres`, `substrate-observe`.

---

## Quick start (Docker Compose)

```bash
# From the repo root:
docker compose up --build
```

Then open **http://localhost:8080**. Health check: `curl localhost:8080/health` → `{"status":"ok"}`.

> **You must pass `--build` after pulling new code.** Plain `docker compose up` reuses the
> previously built image, so you'll see a stale UI. To force a clean image rebuild:
> ```bash
> docker compose build --no-cache substrate-observe && docker compose up
> ```

Services:

| Service | Port | Purpose |
|---------|------|---------|
| `substrate-observe` | 8080 | Go backend + React SPA |
| `prometheus` | 9090 | Scrapes LiteLLM `/metrics` |
| `postgres` | 5432 | Dashboard config (`observe` DB, user `substrate`) |

---

## Connect your LiteLLM proxy

1. **Enable the Prometheus callback** in your LiteLLM `config.yaml`:
   ```yaml
   litellm_settings:
     success_callback: ["prometheus"]
     failure_callback: ["prometheus"]
   ```
   LiteLLM then exposes metrics at `http://<litellm-host>:4000/metrics`.

2. **Point Prometheus at it** in `prometheus/prometheus.yml`. The default target
   `host.docker.internal:4000` reaches a LiteLLM proxy running on the Docker host. If LiteLLM
   is its own Compose service, use `<service-name>:<port>` instead.

3. Restart the stack: `docker compose up --build`.

Until a LiteLLM instance is connected, metric endpoints return empty/zero data gracefully and
the dashboard renders mock telemetry for the prototype screens (see **Placeholders** below).

> **Running a local model (LM Studio / Ollama)?** See **[docs/setup.md](docs/setup.md)** for the
> full LM Studio → LiteLLM → Prometheus → Observe walkthrough, including the onboarding/connection
> health flow and which widgets render real vs. mock data.

---

## Configuration

| Variable | Service | Default | Purpose |
|----------|---------|---------|---------|
| `PROMETHEUS_URL` | substrate-observe | `http://prometheus:9090` | Prometheus query API base |
| `DATABASE_URL` | substrate-observe | `postgresql://substrate:substrate@postgres:5432/observe?sslmode=disable` | Config persistence (optional — degrades gracefully if unreachable) |

The backend is **resilient to missing dependencies**: if Postgres is unreachable it logs a
warning and disables config persistence (`/api/config*` returns 503) while the metrics proxy
keeps working; if Prometheus is down, KPI endpoints return zeros instead of failing.

---

## Local development (without Docker)

```bash
# Backend (serves API on :8080)
cd backend && go run .

# Frontend (Vite dev server, proxies /api/* → :8080)
cd frontend && npm install && npm run dev
```

Tests:
```bash
cd frontend && npm test          # vitest
cd backend  && go build ./... && go vet ./... && go test ./...
```

---

## Placeholders (mock data)

The dashboard faithfully reproduces a 7-screen prototype. Several widgets are **local-inference
telemetry with no LiteLLM/Prometheus source** (VRAM, generation t/s, tool calls, per-request job
log, live feed, energy/savings, runtime config). These render with mock data and are flagged in
[`TODO.md`](TODO.md) (`PH-*` items). The full REAL-vs-PLACEHOLDER mapping is in
[`docs/implementation-plan.md`](docs/implementation-plan.md).

---

## Troubleshooting

### `docker compose up` shows an old UI / none of my changes
You ran it without rebuilding. Run `docker compose up --build` (or `docker compose build
--no-cache substrate-observe`). Docker reuses the cached image otherwise.

### Postgres logs `FATAL: database "substrate" does not exist`
Cosmetic. This came from a healthcheck that defaulted the DB name to the username. Fixed in
`docker-compose.yml` (`pg_isready -U substrate -d observe`). The application DB is `observe`
and is created automatically on first run.

### Wiped/garbled Postgres state after changing credentials
`POSTGRES_USER`/`POSTGRES_DB` only take effect when the data volume is **first** created. If you
change them later, reset the volume:
```bash
docker compose down -v && docker compose up --build
```
(`down -v` deletes the `postgres-data` volume — local config is lost.)

### Docker daemon access from WSL2: `permission denied ... /var/run/docker.sock`
This happens when your shell session started **before** your user was added to the `docker`
group, so the live session lacks the group even though `/etc/group` lists it
(`getent group docker` shows your user, but `id -nG` does not).

1. Ensure membership (usually already done by Docker Desktop):
   ```bash
   sudo usermod -aG docker $USER
   ```
2. In **Windows** PowerShell/CMD, fully restart WSL so a new login applies the group:
   ```powershell
   wsl --shutdown
   ```
   Reopen your WSL terminal. Confirm Docker Desktop is running and this distro is enabled under
   **Settings → Resources → WSL integration**.
3. Verify (no `sudo` needed):
   ```bash
   id -nG | tr ' ' '\n' | grep docker   # prints: docker
   docker ps                            # lists containers, no permission error
   ```
