-- When the holder sent the authorization code. exchange_started_at is earlier: a start that
-- runs out of time still releases the claim, because nothing was sent. Once this is set, the
-- generic claim delete refuses, and a post that may have spent the code is abandoned instead.
ALTER TABLE subscription_logins ADD COLUMN posted_at INTEGER;
