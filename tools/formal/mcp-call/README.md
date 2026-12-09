# MCP tool call grant

Model of one `tools/call` from `createMcpCall`.

- `grantActive` is an active `credential_grants` row for this agent and a selection still pinned in the applied settings.
- `revoke` is disconnect: the envelope is erased and the grant is deleted. `mcpSecret` then refuses the credential.
- `reauth` is `needs_reauth`. The next call cannot read the secret.
- `unpin` is the applied snapshot dropping the tool, changing its digest, or setting the policy to deny.
- `call` is `tools/call`. `guardMcpSelection` and `assertExecutionPermission` run before the request and again after a refresh yield.

Scope outside the consented grant is the refresh-fence model: that token is not saved. This model is whether a call is allowed to start.

## Invariants

- `noUngrantedCall`: a call does not run unless the grant is active and the tool is still pinned.

## Run

```sh
quint test tools/formal/mcp-call/call.qnt --main mcp_call
quint run tools/formal/mcp-call/call.qnt --main mcp_call --backend rust --max-samples 400 --max-steps 8 --seed 1
quint run tools/formal/mcp-call/call.qnt --main mcp_call_ungranted --backend rust --max-samples 200 --max-steps 6 --seed 1 --invariant noUngrantedCall
```

`quint verify --backend veil` is local only. One check of `mcp_call` explored 16 states and reported no violation. That checks this model of the call gate, not that the product spec is the right one.

`mcp_call_ungranted` drops the grant and the pin from `call`. CI expects that run to exit 1 and to print `Invariant violated`.
