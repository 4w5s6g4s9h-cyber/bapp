CREATE TABLE IF NOT EXISTS portfolio_site_tokens (
  token_hash TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_portfolio_site_tokens_owner_expiry
ON portfolio_site_tokens (owner_id, expires_at DESC);
