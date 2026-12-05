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

-- The ChatGPT account a subscription credential signed in as, as a keyed hash so the account
-- identifiers themselves are never stored. Signing in again moves agents only onto a credential
-- of the same account; a credential without a row is assigned by the operator.
CREATE TABLE subscription_accounts (
  credential_id TEXT PRIMARY KEY NOT NULL REFERENCES credentials (credential_id),
  client_id TEXT NOT NULL,
  account_ref TEXT
);
