# OAuth scope refresh

Model of the decision `authorizeMcp` makes after a refresh response, and the same decision in `completeMcpOAuth` after an authorization-code response.

One step here is one step in `packages/agents/src/mcp/authorization/refresh.service.ts`: `exchange` is the token request (the provider may already have rotated the refresh token), and `decide` either saves that answer or marks the credential `needs_reauth` and leaves the previous refresh token in place.

`padded` means the scope string has a leading or trailing space. `split` on whitespace turns that space into an empty token. The repaired check drops empty tokens (`DROP_EMPTY`). The historical check treats the empty token as a scope the grant did not include, so it discards the rotated refresh token.

## Invariants

- `paddingIsNotEscalation`: a settled `needs_reauth` means the provider named a scope outside the grant. A surrounding space is not one.
- `rotationMatchesDecision`: a saved result is the rotated refresh token, and a real escalation is not saved.

## Repaired bug

Shortest historical trace, `DROP_EMPTY = false`:

1. `init`
2. `exchange(pad = true, escalate = false)`
3. `decide` sets `reauth` and does not save the rotation

That trace violates `paddingIsNotEscalation`. With `DROP_EMPTY = true`, `decide` saves the rotation.

## Run

```sh
quint test tools/formal/oauth-scope/scope.qnt --main oauth_scope
quint run tools/formal/oauth-scope/scope.qnt --main oauth_scope --backend rust --max-samples 200 --max-steps 8 --seed 1
quint run tools/formal/oauth-scope/scope.qnt --main oauth_scope_historical --backend rust --max-samples 200 --max-steps 8 --seed 1 --invariant paddingIsNotEscalation
```

The historical command exits 1. `quint verify --backend veil` is local only.
