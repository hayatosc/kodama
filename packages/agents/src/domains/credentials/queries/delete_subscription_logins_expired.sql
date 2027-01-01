DELETE FROM subscription_logins
WHERE keep_until <= :now;
