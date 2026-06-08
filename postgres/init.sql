-- Substrate Observe schema. Kept in sync with backend/internal/db/postgres.go
-- migrations. JSONB is used for all dynamic label-filter / value fields.

CREATE TABLE IF NOT EXISTS dashboard_config (
    key        TEXT PRIMARY KEY,
    value      JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS saved_queries (
    id         BIGSERIAL PRIMARY KEY,
    name       TEXT NOT NULL,
    metric     TEXT NOT NULL,
    filters    JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Change-history log backing the Config & changes screen.
CREATE TABLE IF NOT EXISTS config_changes (
    id         BIGSERIAL PRIMARY KEY,
    field      TEXT NOT NULL,
    model      TEXT,
    from_value TEXT,
    to_value   TEXT,
    changed_by TEXT,
    kind       TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_config_changes_created_at
    ON config_changes (created_at DESC);
