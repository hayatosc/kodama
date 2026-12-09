# Inbox await

Model of one inbox batch around the await in `dispatchInbox`.

`reserve` is `reserveInboxBatch`, inside the serial section. `beginAdmit` is `prepare` and `admit`, outside that section. The reservation stays. A second inbox alarm joins the in-flight `#inboxDispatch` promise instead of starting another dispatch. `awaitDone` is that await returning. `complete` is `markInboxAdmitted`. `retryAfter` is `retryInboxBatch` in the catch, after the await, and only when the submission was not accepted.

## Invariants

- `heldWhileAwaiting`: the reservation is held for the whole admit await.
- `oneAdmission`: a completed batch is not still in flight.

## Run

```sh
quint test tools/formal/inbox-await/await.qnt --main inbox_await
quint run tools/formal/inbox-await/await.qnt --main inbox_await --backend rust --max-samples 400 --max-steps 8 --seed 1
quint run tools/formal/inbox-await/await.qnt --main inbox_await_unfenced --backend rust --max-samples 200 --max-steps 8 --seed 1 --invariant heldWhileAwaiting
```

`quint verify --backend veil` is local only. One check of `inbox_await` explored 12 states for each invariant and reported no violation. That checks this model of the fence, not that the product spec is the right one.

`inbox_await_unfenced` lets the second alarm clear the reservation during the await. CI expects that run to exit 1 and to print `Invariant violated`.
