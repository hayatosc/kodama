# Subscription login claim

Model of one `subscription_logins` row through `finishSubscriptionLogin`.

Each action is one predicate from `packages/agents/src/credentials/queries/`:

- `claim` is `insert_subscription_login_claim.sql`. Takeover requires `sealed_credential` and `exchange_started_at` to be null, and the claim to be stale.
- `recordStart` is `update_subscription_login_exchange.sql`.
- `sendRefused` is a token response with status 4xx other than `invalid_grant`. The provider issued no tokens, so the code was not spent.
- `sendSpent` is every other outcome of that request: tokens, a lost answer, a 5xx, `invalid_grant`, or a body this server will not keep. The code may have been spent.
- `releaseUnsent` is `delete_subscription_login_claim.sql`. The SQL matches the claim and requires `sealed_credential` to be null. It does not look at `exchange_started_at`. `finishSubscriptionLogin` calls it before the post, and again after a refusal that did not spend the code, so a later finish can post again.
- `seal` is `update_subscription_login_credential.sql`.
- `abandon` is `update_subscription_login_abandon.sql`, after a post that may have spent the code. That row is not deleted.

## Invariants

- `oneSpentPost`: a post that may have spent the code happens at most once. A refused post does not count, and releasing it allows another post.
- `sealOrAbandonFollowsSend`: a kept credential spent the code and is not abandoned, and an abandoned login spent the code and was not kept.
- `noSecondPost`: a sealed login counts that one spent post.

## Run

```sh
quint test tools/formal/subscription-login/login.qnt
quint run tools/formal/subscription-login/login.qnt --backend rust --max-samples 400 --max-steps 12 --seed 1
```

`quint verify --backend veil` is local only. One check explored 31 states and reported no violation. That checks this model of the guards, not that the product spec is the right one.

Dropping `not(spent)` from `releaseUnsent` lets a spent post be deleted and posted again. `quint run --invariant oneSpentPost` then exits 1 with `Invariant violated`.
