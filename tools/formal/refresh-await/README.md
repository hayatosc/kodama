# Refresh await

Model of one credential while `authorizeMcp` is inside `exchangeMcpToken`.

`claim` is `claimMcpCredentialLease`. `beginExchange` is the await. `revoke` is `disconnectMcp`, which erases the secret and can run during that await. `resumeSave` is `saveMcpCredentialRefresh`. The statement requires `status = 'active'` and the same lease, so a revoke makes it match no row.

## Invariants

- `revokedStays`: a sealed revocation is not written back to active by the in-flight save.

## Run

```sh
quint test tools/formal/refresh-await/await.qnt --main refresh_await
quint run tools/formal/refresh-await/await.qnt --main refresh_await --backend rust --max-samples 400 --max-steps 8 --seed 1
quint run tools/formal/refresh-await/await.qnt --main refresh_await_ignoring --backend rust --max-samples 200 --max-steps 8 --seed 1 --invariant revokedStays
```

`quint verify --backend veil` is local only. One check of `refresh_await` explored 18 states and reported no violation. That checks this model of the await, not that the product spec is the right one.

`refresh_await_ignoring` drops the active-row check. CI expects that run to exit 1 and to print `Invariant violated`.
