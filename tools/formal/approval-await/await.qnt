// decideDeferredCallInTx expires and updates inside one transactionSync. There is
// no await between the read and the write, so a second request cannot expire
// the row in the middle.
//
// ATOMIC is that transaction. The split module reads the pending row, yields,
// and then writes the approval it already read. The deadline can pass during
// the yield. The write then records an approval that was already stale.
// An approval that was fresh may age afterwards; consume checks the clock
// separately, and expire does not rewrite an approved row.
module await_logic {
  const ATOMIC: bool

  var db: str
  var writer: str
  var fresh: bool
  var approvedFresh: bool

  action init = all {
    db' = "idle",
    writer' = "none",
    fresh' = true,
    approvedFresh' = true,
  }

  action unchanged = all {
    db' = db,
    writer' = writer,
    fresh' = fresh,
    approvedFresh' = approvedFresh,
  }

  action defer: bool = all {
    db == "idle" and writer == "none",
    db' = "pending",
    writer' = writer,
    fresh' = true,
    approvedFresh' = approvedFresh,
  }

  /// The deadline passes. A row approved while fresh stays approved.
  action age: bool = all {
    fresh and db != "idle",
    db' = db,
    writer' = writer,
    fresh' = false,
    approvedFresh' = approvedFresh,
  }

  /// Expire and the decision, in one transactionSync. The row is fresh.
  action decide: bool = all {
    ATOMIC and db == "pending" and fresh and writer == "none",
    db' = "approved",
    writer' = writer,
    fresh' = fresh,
    approvedFresh' = true,
  }

  /// Split path: the pending row has been read, and the update has not run.
  action readPending: bool = all {
    not(ATOMIC) and db == "pending" and fresh and writer == "none",
    db' = db,
    writer' = "holding",
    fresh' = fresh,
    approvedFresh' = approvedFresh,
  }

  /// update_expire_deferred_calls.sql matches a pending row, including during the yield.
  action expire: bool = all {
    db == "pending" and not(fresh),
    db' = "expired",
    writer' = writer,
    fresh' = false,
    approvedFresh' = approvedFresh,
  }

  /// The split update writes the decision it read. It does not look at the clock again.
  action writeApprove: bool = all {
    not(ATOMIC) and writer == "holding",
    db' = "approved",
    writer' = "none",
    fresh' = fresh,
    approvedFresh' = fresh,
  }

  action step = any {
    defer,
    age,
    decide,
    readPending,
    expire,
    writeApprove,
    unchanged,
  }

  /// The row was inside its deadline when the approval was written.
  invariant approvedWasFresh = db != "approved" or approvedFresh

  run atomicApproveTest = init.then(defer).then(decide).then(all {
    assert(db == "approved"),
    assert(fresh),
    assert(approvedFresh),
    assert(writer == "none"),
    db' = db,
    writer' = writer,
    fresh' = fresh,
    approvedFresh' = approvedFresh,
  })

  run agedApprovalStaysTest = init.then(defer).then(decide).then(age).then(all {
    assert(db == "approved"),
    assert(not(fresh)),
    assert(approvedFresh),
    db' = db,
    writer' = writer,
    fresh' = fresh,
    approvedFresh' = approvedFresh,
  })

  run expireBeforeDecideTest = init.then(defer).then(age).then(expire).then(all {
    assert(db == "expired"),
    assert(not(fresh)),
    db' = db,
    writer' = writer,
    fresh' = fresh,
    approvedFresh' = approvedFresh,
  })
}

module approval_await {
  import await_logic(ATOMIC = true).*
}

/// The decision yields between the read and the update.
module approval_await_split {
  import await_logic(ATOMIC = false).*
}
