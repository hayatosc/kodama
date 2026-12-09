# MCP OAuth refresh fence

Model of one credential row while `authorizeMcp` refreshes it and `disconnectMcp` revokes it.

Each action is one compare-and-swap from `packages/agents/src/mcp/authorization/queries/`:

- `claim` is `update_claim_mcp_credential_lease.sql` (active, no lease).
- `send` is the single token request after the lease is held.
- `save` is `update_save_mcp_credential_refresh.sql`. It matches `status = 'active'` and the lease id. It does not read `lease_expires_at`, so the holder can still commit after the lease clock passes.
- `needsReauth` is `update_mark_mcp_credential_needs_reauth.sql`.
- `release` is the pre-request lease release.
- `stale` is `update_mark_mcp_credentials_stale_lease.sql`.
- `revoke` is `update_erase_mcp_secret.sql`.

A lost race is an action whose guard is false. The model does not replay a refresh token after `needs_reauth` or `revoked`.

## Invariants

- `terminalClearsLease`: `needs_reauth` and `revoked` hold no lease and no in-flight send.
- `noRefreshReplay`: at most one send beyond the number of stored rotations.
- `rotationFollowsSend`: a stored rotation counts a send that preceded it.

## Run

```sh
quint test tools/formal/oauth-refresh/refresh.qnt
quint run tools/formal/oauth-refresh/refresh.qnt --backend rust --max-samples 400 --max-steps 12 --seed 1
```

`quint verify --backend veil` is local only. One check explored 27 states and reported no violation. That checks this model of the SQL guards, not that the product spec is the right one.

Dropping `status == "active"` from `claim` lets a revoked row take a lease. `quint run --invariant terminalClearsLease` then exits 1 with `Invariant violated`.
