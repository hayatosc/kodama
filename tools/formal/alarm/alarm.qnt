// One alarm purpose.
//
// The actions follow packages/agents/src/domains/agent/runtime/alarms.ts.
// claimDueAlarms deletes the pending deadline only on a first claim.
// A retry writes a new claim id and leaves that deadline in place.
// acknowledgeAlarm deletes a claim only when the id matches.
//
// KEEP_PENDING is the repaired retry. The dropping module clears the deadline.
module alarm_logic {
  const KEEP_PENDING: bool

  var pending: str
  var claim: str
  var survivor: bool
  var protected: bool
  var epoch: int

  action init = all {
    pending' = "none",
    claim' = "none",
    survivor' = false,
    protected' = false,
    epoch' = 0,
  }

  action unchanged = all {
    pending' = pending,
    claim' = claim,
    survivor' = survivor,
    protected' = protected,
    epoch' = epoch,
  }

  /// Register a deadline. One written during a live claim must survive a retry.
  action schedule: bool = all {
    pending' = "later",
    claim' = claim,
    survivor' = claim == "held",
    protected' = protected,
    epoch' = epoch,
  }

  /// The pending deadline becomes due.
  action elapse: bool = all {
    pending == "later",
    pending' = "due",
    claim' = claim,
    survivor' = survivor,
    protected' = protected,
    epoch' = epoch,
  }

  /// First claim of a due purpose. The pending key is deleted.
  action claimFresh: bool = all {
    claim == "none" and pending == "due" and epoch < 2,
    pending' = "none",
    claim' = "held",
    survivor' = false,
    protected' = false,
    epoch' = epoch + 1,
  }

  /// Retry. The code writes a new claim and does not delete the pending key.
  action claimRetry: bool = all {
    claim == "held" and epoch < 2,
    pending' = if (KEEP_PENDING) pending else "none",
    claim' = "held",
    survivor' = survivor,
    protected' = true,
    epoch' = epoch + 1,
  }

  /// Acknowledge the current claim id.
  action ack: bool = all {
    claim == "held",
    pending' = pending,
    claim' = "none",
    survivor' = survivor,
    protected' = false,
    epoch' = epoch,
  }

  /// An older claim id. The current claim stays.
  action ackStale: bool = all {
    protected and claim == "held",
    pending' = pending,
    claim' = claim,
    survivor' = survivor,
    protected' = true,
    epoch' = epoch,
  }

  action step = any {
    schedule,
    elapse,
    claimFresh,
    claimRetry,
    ack,
    ackStale,
    unchanged,
  }

  /// A deadline registered during a claim is still pending after a retry.
  invariant survivorMeansPending = not(survivor) or pending != "none"

  /// A stale acknowledgement does not clear the claim it does not name.
  invariant staleKeepsClaim = not(protected) or claim == "held"

  run retryKeepsDeadlineTest =
    init.then(schedule).then(elapse).then(claimFresh).then(schedule).then(claimRetry).then(all {
      assert(claim == "held"),
      assert(pending == "later"),
      assert(survivor),
      pending' = pending,
      claim' = claim,
      survivor' = survivor,
      protected' = protected,
      epoch' = epoch,
    })

  run staleAckKeepsClaimTest =
    init.then(schedule).then(elapse).then(claimFresh).then(claimRetry).then(ackStale).then(all {
      assert(claim == "held"),
      assert(protected),
      pending' = pending,
      claim' = claim,
      survivor' = survivor,
      protected' = protected,
      epoch' = epoch,
    })

  run matchingAckClearsClaimTest = init.then(schedule).then(elapse).then(claimFresh).then(ack).then(all {
    assert(claim == "none"),
    assert(not(protected)),
    pending' = pending,
    claim' = claim,
    survivor' = survivor,
    protected' = protected,
    epoch' = epoch,
  })
}

module alarm {
  import alarm_logic(KEEP_PENDING = true).*
}

/// A retry deletes the pending deadline a handler registered during the attempt.
module alarm_dropping {
  import alarm_logic(KEEP_PENDING = false).*
}
