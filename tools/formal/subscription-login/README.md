# Subscription login claim

Model of one `subscription_logins` row through `finishSubscriptionLogin`.

Each action is one predicate from `packages/agents/src/credentials/queries/`:

- `claim` is `insert_subscription_login_claim.sql`. Takeover requires `sealed_credential` and `exchange_started_at` to be null, and the claim to be stale.
- `recordStart` is `update_subscription_login_exchange.sql`.
- `send` is the token request. It runs only after that update.
- `releaseUnsent` is `delete_subscription_login_claim.sql` before the code is posted. The row is gone, so a later finish may claim it.
- `seal` is `update_subscription_login_credential.sql`.
- `abandon` is `update_subscription_login_abandon.sql`, after the code may have been spent.

## Invariants

- `singleSend`: the authorization code is posted at most once.
- `sealOrAbandonFollowsSend`: a kept credential was posted and is not abandoned, and an abandoned login was posted and was not kept.
- `noSecondPost`: a sealed login counts that one post.

## Run

```sh
quint test tools/formal/subscription-login/login.qnt
quint run tools/formal/subscription-login/login.qnt --backend rust --max-samples 400 --max-steps 12 --seed 1
```

`quint verify --backend veil` is local only. One check explored 7 states and reported no violation. That checks this model of the SQL guards, not that the product spec is the right one.

Allowing `send` without `not(sent)`, bounded at two posts, makes `singleSend` fail. `quint run --invariant singleSend` then exits 1 with `Invariant violated`.
