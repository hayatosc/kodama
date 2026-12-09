# Deferred tool approval

Model of one `kodama_deferred_calls` row through `decideDeferredCallInTx` and `consumeApprovedCall`.

Each action is one predicate from `packages/agents/src/agent/local-db/queries/`:

- `defer` is the insert of a pending row. The operator has not decided it.
- `approve` and `deny` are `update_decide_deferred_call.sql`. The row must be `pending`. `decideDeferredCallInTx` expires stale pending rows before that update, so a row past its deadline is not approved.
- `expire` is `update_expire_deferred_calls.sql`. It matches `pending` only. An approved row is left in place.
- `age` is that deadline passing. `consumeApprovedCall` still requires `expires_at > now`, so an aged approval is not consumed.
- `consume` is `update_consume_deferred_call.sql` (`state = 'approved'`). It runs once.

`AgentService.resolveDeferredCall` is the only decide caller. No model tool approves its own call.

## Invariants

- `grantedConsume`: a consume counts an operator grant.
- `consumeOnce`: the row is consumed at most once.
- `noConsumeBeforeGrant`: a denied, expired, or still-pending row has not been consumed.

## Run

```sh
quint test tools/formal/approval/approval.qnt --main approval
quint run tools/formal/approval/approval.qnt --main approval --backend rust --max-samples 400 --max-steps 8 --seed 1
quint run tools/formal/approval/approval.qnt --main approval_ungranted --backend rust --max-samples 200 --max-steps 6 --seed 1 --invariant grantedConsume
```

`quint verify --backend veil` is local only. One check of `approval` explored 10 states and reported no violation. That checks this model of the guards, not that the product spec is the right one.

`approval_ungranted` drops the grant from `consume`. CI expects that run to exit 1 and to print `Invariant violated`.
