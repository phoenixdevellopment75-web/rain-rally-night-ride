-- Cloudflare D1 schema for +4° Rain Rally Night Ride Global Leaderboard.
-- Stores ONLY public non-identifying ranking fields (NO email, NO raw IP, NO tokens, NO device IDs).

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,            -- pseudonymous opaque hash (never email/IP/device ID)
  display_name TEXT NOT NULL,         -- sanitized 1-24 chars
  country_code TEXT NOT NULL,         -- ISO-style 2 uppercase ASCII letters or 'XX'
  mode TEXT NOT NULL CHECK (mode IN ('rally', 'sprint')),
  value REAL NOT NULL,                -- meters for rally (higher=better), ms for sprint (lower=better)
  distance_m REAL NOT NULL,
  elapsed_ms REAL NOT NULL,
  top_speed_kmh INTEGER NOT NULL,
  seed TEXT NOT NULL,
  car_color TEXT NOT NULL,            -- strict #rrggbb
  created_at TEXT NOT NULL            -- ISO UTC timestamp
);

CREATE INDEX IF NOT EXISTS idx_runs_rally ON runs (mode, value DESC) WHERE mode = 'rally';
CREATE INDEX IF NOT EXISTS idx_runs_sprint ON runs (mode, value ASC) WHERE mode = 'sprint';

-- Single-use nonce table prevents replay/duplicate submissions of the same signed run token.
CREATE TABLE IF NOT EXISTS used_nonces (
  nonce TEXT PRIMARY KEY,
  used_at_ms INTEGER NOT NULL
);

-- Short-lived sliding-window rate limits keyed by ephemeral SHA-256 hash (rotated salt; raw IP never stored).
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_start_ms INTEGER NOT NULL,
  hits INTEGER NOT NULL
);
