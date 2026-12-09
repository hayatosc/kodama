# MCP OAuth callback claim

Model of one `mcp_oauth_transactions` row through `completeMcpOAuth`.

Each action is one predicate from `packages/agents/src/mcp/authorization/queries/`:

- `claimCode` and `claimDeny` are `update_claim_mcp_oauth_transaction.sql`. The row must be `pending`, and `expires_at` must still be in the future.
- `send` is the token request that follows a claim. It posts the authorization code once.
- `complete` is `update_complete_mcp_oauth_transaction.sql` (`status = 'exchanging'` and the server revision still matches).
- `markFailed` is `update_fail_mcp_oauth_transaction.sql`.
- `expire` is `update_expire_mcp_oauth_transaction.sql`. It is that time fence: a `pending` or `exchanging` row past its deadline becomes `reauth`, so a later claim does not match.
- `rebind` is the server revision changing after the transaction was stored.

A second claim does not match `pending`, and neither does a claim after `expire`. A lost completion acknowledgement that finds the completed row is the `completed` state; it does not post the code again.

## Invariants

- `singleClaim`: a callback is claimed at most once.
- `codeFollowsClaim`: completion stored a posted code, and a denial posted none.
- `noReplay`: a posted code stays on an exchanging, completed, or reauth row.

## Run

```sh
quint test tools/formal/oauth-callback/callback.qnt
quint run tools/formal/oauth-callback/callback.qnt --backend rust --max-samples 400 --max-steps 10 --seed 1
```

`quint verify --backend veil` is local only. One check explored 16 states and reported no violation. That checks this model of the SQL guards, not that the product spec is the right one.

Allowing `claimCode` from any phase, bounded at two claims, makes `singleClaim` fail. `quint run --invariant singleClaim` then exits 1 with `Invariant violated`.
