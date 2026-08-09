CREATE TABLE IF NOT EXISTS portfolio_state (
  owner_id TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  payload_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS portfolio_versions (
  owner_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, revision)
);

CREATE INDEX IF NOT EXISTS idx_portfolio_versions_owner_revision
ON portfolio_versions (owner_id, revision DESC);
