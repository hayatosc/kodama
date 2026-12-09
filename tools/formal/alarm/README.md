# Alarm claim

Model of one purpose in `packages/agents/src/agent/runtime/alarms.ts`.

- `schedule` is `setAlarm` / `setAlarmNoLaterThan` writing the pending deadline.
- `elapse` is that deadline becoming due.
- `claimFresh` is the first `claimDueAlarms` for the purpose. It deletes the pending key and writes a claim.
- `claimRetry` is a later claim of the same purpose. It writes a new claim id and does not delete the pending key, so a deadline registered during the previous attempt remains.
- `ack` is `acknowledgeAlarm` for the current claim id.
- `ackStale` is `acknowledgeAlarm` for an older id. The current claim stays.

## Invariants

- `survivorMeansPending`: a deadline written while a claim is held is still pending after a retry.
- `staleKeepsClaim`: an acknowledgement that does not name the current claim does not clear it.

## Run

```sh
quint test tools/formal/alarm/alarm.qnt --main alarm
quint run tools/formal/alarm/alarm.qnt --main alarm --backend rust --max-samples 400 --max-steps 8 --seed 1
quint run tools/formal/alarm/alarm.qnt --main alarm_dropping --backend rust --max-samples 200 --max-steps 8 --seed 1 --invariant survivorMeansPending
```

`quint verify --backend veil` is local only. One check of `alarm` explored 22 states and reported no violation. That checks this model of the claim rules, not that the product spec is the right one.

`alarm_dropping` clears the pending deadline on retry. CI expects that run to exit 1 and to print `Invariant violated`.

<!-- CI probe: select only this spec. -->
