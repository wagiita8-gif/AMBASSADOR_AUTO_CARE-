-- Shared database-backed rate limits for public authentication endpoints.
-- Apply after migrations 001-004 on an isolated staging database.

BEGIN;

CREATE TABLE IF NOT EXISTS api_rate_limits (
  scope TEXT NOT NULL,
  key_hash CHAR(64) NOT NULL,
  window_started_at TIMESTAMPTZ NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (scope, key_hash)
);

CREATE INDEX IF NOT EXISTS idx_api_rate_limits_updated_at
  ON api_rate_limits (updated_at);

COMMIT;
