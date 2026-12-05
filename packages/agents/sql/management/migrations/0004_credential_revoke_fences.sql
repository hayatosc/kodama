-- A revocation the operator reviewed opens a fence first and closes it last in the same batch, so
-- the batch rolls back when a grant or reference exists that the operator did not review.
CREATE TABLE credential_revoke_fences (
  operation_id TEXT PRIMARY KEY NOT NULL,
  admitted BOOL NOT NULL CHECK (admitted IN (0, 1)),
  CONSTRAINT credential_revoke_admitted CHECK (admitted = 1)
);
