-- One row per ChatGPT login being finished: who holds its single-use authorization code (each
-- claim has its own claim_id, so a holder that was taken over changes nothing), when that holder
-- started exchanging it (after which no other finish may), when it gave the login up after an
-- exchange whose outcome it cannot know, and, once exchanged, the tokens sealed with a KEK-derived
-- key until they are registered.
CREATE TABLE subscription_logins (
  request_id TEXT PRIMARY KEY NOT NULL,
  claim_id TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  exchange_started_at INTEGER,
  abandoned_at INTEGER,
  sealed_credential TEXT,
  keep_until INTEGER NOT NULL
);

-- The OAuth client a subscription credential signed in with; signing in again for its provider
-- reuses it.
CREATE TABLE subscription_clients (
  credential_id TEXT PRIMARY KEY NOT NULL REFERENCES credentials (credential_id),
  client_id TEXT NOT NULL
);
