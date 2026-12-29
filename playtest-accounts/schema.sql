-- Primalbound World playtest accounts. Every table is prefixed pt_ so the
-- schema can live beside other Primalbound tables without touching them.
-- Safe to run on every start.

CREATE TABLE IF NOT EXISTS pt_accounts (
  id uuid PRIMARY KEY,
  email text NOT NULL,
  email_lower text NOT NULL UNIQUE,
  hunter_name varchar(24) NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','approved','removed')),
  news_opt_in boolean NOT NULL DEFAULT false,
  age_confirmed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  last_login_at timestamptz
);

-- One open login code per email. A sign-up that has not been confirmed yet
-- lives only here (pending_signup) and disappears when the code expires.
CREATE TABLE IF NOT EXISTS pt_login_codes (
  email_lower text PRIMARY KEY,
  code_hash char(64) NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  sent_in_window integer NOT NULL DEFAULT 1,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  pending_signup jsonb
);

CREATE TABLE IF NOT EXISTS pt_sessions (
  token_hash char(64) PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES pt_accounts(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('web','app')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pt_sessions_account ON pt_sessions(account_id);
CREATE INDEX IF NOT EXISTS pt_sessions_expiry ON pt_sessions(expires_at);

-- Play stats: one row per account, overwritten by each report from the game.
CREATE TABLE IF NOT EXISTS pt_progress (
  account_id uuid PRIMARY KEY REFERENCES pt_accounts(id) ON DELETE CASCADE,
  game_version text NOT NULL DEFAULT '',
  build integer NOT NULL DEFAULT 0,
  sessions integer NOT NULL DEFAULT 0,
  play_seconds bigint NOT NULL DEFAULT 0,
  crashes integer NOT NULL DEFAULT 0,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pt_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL
);

-- Counts login emails per day so the free email plan's daily limit is never passed.
CREATE TABLE IF NOT EXISTS pt_mail_days (
  day date PRIMARY KEY,
  sent integer NOT NULL DEFAULT 0
);

-- Discord stage roles. best_stage is the furthest stage any report has named
-- (the game sends the stage the hunter stands before), so a new save or a
-- lower report never takes a role away.
ALTER TABLE pt_progress ADD COLUMN IF NOT EXISTS best_stage integer NOT NULL DEFAULT 0;
ALTER TABLE pt_accounts ADD COLUMN IF NOT EXISTS discord_roles_blocked boolean NOT NULL DEFAULT false;

-- One Discord account per playtest account, and the other way round.
-- synced_role: the role id given last ('' = none of them), NULL = never synced.
CREATE TABLE IF NOT EXISTS pt_discord_links (
  account_id uuid PRIMARY KEY REFERENCES pt_accounts(id) ON DELETE CASCADE,
  discord_id text NOT NULL UNIQUE,
  discord_name text NOT NULL DEFAULT '',
  linked_at timestamptz NOT NULL DEFAULT now(),
  synced_role text,
  sync_state text NOT NULL DEFAULT 'pending' CHECK (sync_state IN ('pending','done','not_in_server','error')),
  last_try_at timestamptz
);
