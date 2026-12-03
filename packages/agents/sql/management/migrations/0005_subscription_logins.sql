-- One row per ChatGPT login being finished: who holds its single-use authorization code, and,
-- once exchanged, the tokens sealed with a KEK-derived key until they are registered.
CREATE TABLE subscription_logins (
  request_id TEXT PRIMARY KEY NOT NULL,
  claimed_at INTEGER NOT NULL,
  sealed_credential TEXT,
  keep_until INTEGER NOT NULL
);
