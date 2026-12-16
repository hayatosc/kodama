# Subscription login claim

Model of one `subscription_logins` row through `finishSubscriptionLogin`.

Each action is one predicate from `packages/agents/src/credentials/queries/`:

- `claim` is `insert_subscription_login_claim.sql`. Takeover requires `sealed_credential` and `exchange_started_at` to be null, and the claim to be stale.
- `recordStart` is `update_subscription_login_exchange.sql`.
- `sendRefused` is a token response with status 4xx other than `invalid_grant`. The provider issued no tokens, so the code was not spent.
- `sendSpent` is every other outcome of that request: tokens, a lost answer, a 5xx, `invalid_grant`, or a body this server will not keep. The code may have been spent.
- `releaseUnsent` is `delete_subscription_login_claim.sql` before the post, and `delete_subscription_login_refusal.sql` after a refusal. `exchange_started_at` is set when the holder starts, which can still be released when the remaining claim time is too short to send. `posted_at` is set when the code is sent. The generic delete requires `posted_at` and `abandoned_at` to be null, so a spent or unknown post cannot be deleted and retried, including a login abandoned before `posted_at` existed. A refusal that did not spend the code deletes through the refusal statement, which requires `posted_at`.
- `seal` is `update_subscription_login_credential.sql`. It requires `abandoned_at` to be null.
- `abandon` is `update_subscription_login_abandon.sql`, after a post that may have spent the code. That row is not deleted.

## Invariants

- `oneSpentPost`: a post that may have spent the code happens at most once. A refused post does not count, and releasing it allows another post.
- `sealOrAbandonFollowsSend`: a kept credential spent the code and is not abandoned, and an abandoned login spent the code and was not kept.
- `noSecondPost`: a sealed login counts that one spent post.

## Run

```sh
quint test tools/formal/subscription-login/login.qnt --main subscription_login
quint run tools/formal/subscription-login/login.qnt --main subscription_login --backend rust --max-samples 400 --max-steps 12 --seed 1
```

`subscription_login_historical` is the old SQL: `releaseUnsent` does not require `not(spent)`, and `seal` does not require `not(abandoned)`.

```sh
quint run tools/formal/subscription-login/login.qnt --main subscription_login_historical --backend rust --max-samples 400 --max-steps 12 --seed 1 --invariant oneSpentPost
quint run tools/formal/subscription-login/login.qnt --main subscription_login_historical --backend rust --max-samples 400 --max-steps 12 --seed 1 --invariant sealOrAbandonFollowsSend
```

Both exit 1 and print `Invariant violated`. The first is a spent post deleted and posted again. The second is tokens kept on an abandoned login.

`quint verify --backend veil` is local only. One check of the repaired module explored 31 states and reported no violation. That checks this model of the guards, not that the product spec is the right one.
