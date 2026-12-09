// dispatchInbox reserves a batch inside the serial section, then awaits prepare
// and admit outside that section, then marks or retries back inside it.
//
// A second inbox alarm joins the in-flight #inboxDispatch promise. It does not
// reserve again and it does not call retryInboxBatch while the first dispatch
// is still awaiting. The reservation stays until that dispatch finishes.
//
// FENCE is that promise. The unfenced module lets the second alarm clear the
// reservation during the await.
module await_logic {
  const FENCE: bool

  var reserved: bool
  var inflight: bool
  var admitted: bool
  var attempts: int

  action init = all {
    reserved' = false,
    inflight' = false,
    admitted' = false,
    attempts' = 0,
  }

  action unchanged = all {
    reserved' = reserved,
    inflight' = inflight,
    admitted' = admitted,
    attempts' = attempts,
  }

  /// reserveInboxBatch, before the admit await.
  action reserve: bool = all {
    not(reserved) and not(inflight) and not(admitted),
    reserved' = true,
    inflight' = inflight,
    admitted' = admitted,
    attempts' = attempts,
  }

  /// prepare and admit. The reservation is still held. #inboxDispatch is set.
  action beginAdmit: bool = all {
    reserved and not(inflight) and not(admitted),
    reserved' = reserved,
    inflight' = true,
    admitted' = admitted,
    attempts' = attempts,
  }

  /// The await returned. The same dispatch is back inside serialize.
  action awaitDone: bool = all {
    inflight and reserved and not(admitted),
    reserved' = reserved,
    inflight' = false,
    admitted' = admitted,
    attempts' = attempts,
  }

  /// markInboxAdmitted after the await.
  action complete: bool = all {
    reserved and not(inflight) and not(admitted),
    reserved' = false,
    inflight' = inflight,
    admitted' = true,
    attempts' = attempts,
  }

  /// retryInboxBatch after the await, still inside the same dispatch.
  action retryAfter: bool = all {
    reserved and not(inflight) and not(admitted) and attempts < 2,
    reserved' = false,
    inflight' = inflight,
    admitted' = admitted,
    attempts' = attempts + 1,
  }

  /// A second alarm clears the reservation while the first is still awaiting.
  action sneakRetry: bool = all {
    not(FENCE) and inflight and reserved and attempts < 2,
    reserved' = false,
    inflight' = inflight,
    admitted' = admitted,
    attempts' = attempts + 1,
  }

  action step = any {
    reserve,
    beginAdmit,
    awaitDone,
    complete,
    retryAfter,
    sneakRetry,
    unchanged,
  }

  /// The reservation is held for the whole admit await.
  invariant heldWhileAwaiting = not(inflight) or reserved

  /// A completed batch is not still in flight.
  invariant oneAdmission = not(admitted) or not(inflight)

  run heldAcrossTheAwaitTest = init.then(reserve).then(beginAdmit).then(all {
    assert(inflight),
    assert(reserved),
    assert(not(admitted)),
    reserved' = reserved,
    inflight' = inflight,
    admitted' = admitted,
    attempts' = attempts,
  })

  run completeAfterTheAwaitTest = init.then(reserve).then(beginAdmit).then(awaitDone).then(complete).then(all {
    assert(admitted),
    assert(not(reserved)),
    assert(not(inflight)),
    reserved' = reserved,
    inflight' = inflight,
    admitted' = admitted,
    attempts' = attempts,
  })

  run retryAfterTheAwaitTest = init.then(reserve).then(beginAdmit).then(awaitDone).then(retryAfter).then(all {
    assert(not(reserved)),
    assert(not(inflight)),
    assert(attempts == 1),
    reserved' = reserved,
    inflight' = inflight,
    admitted' = admitted,
    attempts' = attempts,
  })
}

module inbox_await {
  import await_logic(FENCE = true).*
}

/// The second alarm retries the batch during the first dispatch's await.
module inbox_await_unfenced {
  import await_logic(FENCE = false).*
}
