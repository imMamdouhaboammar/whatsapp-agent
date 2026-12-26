-- Version 41. Layered typed runtime settings registry (#928).
-- Mirrors the SQLite domain.settings_registry version 1 migration.
CREATE TABLE IF NOT EXISTS wa_agent.runtime_settings (
  key TEXT NOT NULL,
  layer TEXT NOT NULL CHECK (layer IN ('default', 'business')),
  value_json TEXT NOT NULL,
  locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
  updated_at BIGINT NOT NULL,
  updated_by TEXT,
  PRIMARY KEY (key, layer)
);
