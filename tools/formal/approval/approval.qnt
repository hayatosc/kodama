// One deferred tool approval.
//
// The actions follow
// packages/agents/src/domains/object-storage/queries/update_decide_deferred_call.sql,
// update_expire_deferred_calls.sql, and update_consume_deferred_call.sql,
// in the order decideDeferredCallInTx and consumeApprovedCall run them.
// Expire moves only a pending row. An approved row past its deadline is not
// rewritten; consume itself requires expires_at to still be in the future.
// The operator is the only caller of decide. A model tool cannot approve.
//
// REQUIRE_GRANT is the repaired consume. The ungranted module drops it.
module approval_logic {
  const REQUIRE_GRANT: bool

  var phase: str
  var fresh: bool
  var granted: bool
  var consumes: int

  action init = all {
    phase' = "idle",
    fresh' = true,
    granted' = false,
    consumes' = 0,
  }

  action unchanged = all {
    phase' = phase,
    fresh' = fresh,
    granted' = granted,
    consumes' = consumes,
  }

  /// Ask the operator. One idle row becomes pending.
  action defer: bool = all {
    phase == "idle",
    phase' = "pending",
    fresh' = true,
    granted' = false,
    consumes' = consumes,
  }

  /// The approval clock passes. Expire has not yet rewritten a pending row.
  action age: bool = all {
    fresh and phase != "idle",
    phase' = phase,
    fresh' = false,
    granted' = granted,
    consumes' = consumes,
  }

  /// Operator approval. The row must still be pending and inside its deadline.
  action approve: bool = all {
    phase == "pending" and fresh,
    phase' = "approved",
    fresh' = fresh,
    granted' = true,
    consumes' = consumes,
  }

  /// Operator denial. The same pending and deadline fence as approve.
  action deny: bool = all {
    phase == "pending" and fresh,
    phase' = "denied",
    fresh' = fresh,
    granted' = false,
    consumes' = consumes,
  }

  /// update_expire_deferred_calls.sql matches pending rows only.
  action expire: bool = all {
    phase == "pending" and not(fresh),
    phase' = "expired",
    fresh' = false,
    granted' = false,
    consumes' = consumes,
  }

  /// Consume the approved row once, while it is still inside its deadline.
  action consume: bool = all {
    (not(REQUIRE_GRANT) or (phase == "approved" and fresh and granted)) and consumes < 2,
    phase' = "consumed",
    fresh' = fresh,
    granted' = granted,
    consumes' = consumes + 1,
  }

  action step = any {
    defer,
    age,
    approve,
    deny,
    expire,
    consume,
    unchanged,
  }

  /// A consume counts an operator grant. Denial and expiry do not grant one.
  invariant grantedConsume = consumes == 0 or granted

  /// The row is consumed at most once.
  invariant consumeOnce = consumes <= 1

  /// Denial, expiry, and an unapproved row hold no consume.
  invariant noConsumeBeforeGrant = phase != "denied" and phase != "expired" and phase != "pending" or consumes == 0

  run approveOnceTest = init.then(defer).then(approve).then(consume).then(all {
    assert(phase == "consumed"),
    assert(consumes == 1),
    assert(granted),
    phase' = phase,
    fresh' = fresh,
    granted' = granted,
    consumes' = consumes,
  })

  run denyDoesNotGrantTest = init.then(defer).then(deny).then(all {
    assert(phase == "denied"),
    assert(consumes == 0),
    assert(not(granted)),
    phase' = phase,
    fresh' = fresh,
    granted' = granted,
    consumes' = consumes,
  })

  run expireBlocksApproveTest = init.then(defer).then(age).then(expire).then(all {
    assert(phase == "expired"),
    assert(consumes == 0),
    phase' = phase,
    fresh' = fresh,
    granted' = granted,
    consumes' = consumes,
  })

  run agedApprovalCannotBeConsumedTest = init.then(defer).then(approve).then(age).then(all {
    assert(phase == "approved"),
    assert(not(fresh)),
    assert(consumes == 0),
    phase' = phase,
    fresh' = fresh,
    granted' = granted,
    consumes' = consumes,
  })
}

module approval {
  import approval_logic(REQUIRE_GRANT = true).*
}

/// Consume no longer requires an operator grant, so an idle row can be consumed.
module approval_ungranted {
  import approval_logic(REQUIRE_GRANT = false).*
}
