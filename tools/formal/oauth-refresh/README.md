# MCP OAuth refresh fence

Model of one credential row while `authorizeMcp` refreshes it and `disconnectMcp` revokes it.

Each action is one compare-and-swap from `packages/agents/src/mcp/authorization/queries/`:

- `claim` is `update_claim_mcp_credential_lease.sql` (`status = 'active'` and no lease).
- `send` is the single token request after the lease is held.
- `save` is `update_save_mcp_credential_refresh.sql`. It matches `status = 'active'` and the lease id. It does not read `lease_expires_at`, so the holder can still commit after the lease clock passes.
- `needsReauth` is `update_mark_mcp_credential_needs_reauth.sql` (`status = 'active'` and the lease id). The SQL does not require a token request. `authorizeMcp` marks the row when the lease is held, including when the client secret cannot be read, unless it aborted before the request or the agent grant was revoked.
- `release` is `update_release_credential_lease.sql`, which matches the lease id only. `authorizeMcp` calls it only when the signal aborts before the token request, while the row is still active.
- `stale` is `update_mark_mcp_credentials_stale_lease.sql`. That update matches the revision and the lease id, with no expiry predicate. `authorizeMcp` checks `leaseExpiresAt` before calling it, which is the model's `expire` then `stale` sequence.
- `revoke` is `update_erase_mcp_secret.sql`.

A lost race is an action whose guard is false. The model does not replay a refresh token after `needs_reauth` or `revoked`.

## Invariants

- `terminalClearsLease`: `needs_reauth` and `revoked` hold no lease and no in-flight send.
- `noRefreshReplay`: at most one send beyond the number of stored rotations.
- `rotationFollowsSend`: a stored rotation counts a send that preceded it.

## Run

```sh
quint test tools/formal/oauth-refresh/refresh.qnt --main oauth_refresh
quint run tools/formal/oauth-refresh/refresh.qnt --main oauth_refresh --backend rust --max-samples 400 --max-steps 12 --seed 1
quint run tools/formal/oauth-refresh/refresh.qnt --main oauth_refresh_unfenced --backend rust --max-samples 200 --max-steps 8 --seed 1 --invariant terminalClearsLease
```

`quint verify --backend veil` is local only. One check of `oauth_refresh` explored 27 states and reported no violation. That checks this model of the guards, not that the product spec is the right one.

`oauth_refresh_unfenced` drops `status = 'active'` from `claim`. CI expects that run to exit 1 and to print `Invariant violated`.
