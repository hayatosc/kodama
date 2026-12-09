# Approval await

Model of one deferred call around `decideDeferredCallInTx`.

The product expires stale pending rows and applies the decision inside one `transactionSync`. There is no await between those two statements, so a second request cannot expire the row after it has been read and before it is updated.

`age` is the deadline passing. `expire` is `update_expire_deferred_calls.sql`, which matches `pending` only. `decide` is the atomic pair. The split module reads, yields, and then writes the approval it already observed.

## Invariants

- `approvedWasFresh`: the row was inside its deadline when the approval was written. Aging afterwards leaves the row approved; `expire` does not rewrite it.

## Run

```sh
quint test tools/formal/approval-await/await.qnt --main approval_await
quint run tools/formal/approval-await/await.qnt --main approval_await --backend rust --max-samples 400 --max-steps 8 --seed 1
quint run tools/formal/approval-await/await.qnt --main approval_await_split --backend rust --max-samples 200 --max-steps 8 --seed 1 --invariant approvedWasFresh
```

`quint verify --backend veil` is local only. One check of `approval_await` explored 6 states and reported no violation. That checks this model of the transaction, not that the product spec is the right one.

`approval_await_split` yields between the read and the update. CI expects that run to exit 1 and to print `Invariant violated`.
