// MCP OAuth refresh fence, one credential row.
//
// The actions are the predicates in
// packages/agents/src/domains/mcp/authorization/queries/update_claim_mcp_credential_lease.sql,
// update_save_mcp_credential_refresh.sql, update_mark_mcp_credential_needs_reauth.sql,
// update_mark_mcp_credentials_stale_lease.sql, and update_erase_mcp_secret.sql,
// in the order authorizeMcp and disconnectMcp run them.
// A compare-and-swap is one action: the WHERE clause is the guard, and a lost
// race is an action that does not fire. Save does not read lease_expires_at;
// the holder may still commit after the lease clock has passed, until a stale
// mark or a revoke clears the lease.
//
// REQUIRE_ACTIVE is the repaired claim. The SQL claim matches only an active
// row. The unfenced module drops that conjunct.
module refresh_logic {
  const REQUIRE_ACTIVE: bool
  var status: str
  var lease: str
  var fresh: bool
  var sent: bool
  var exchanges: int
  var rotations: int

  action init = all {
    status' = "active",
    lease' = "none",
    fresh' = true,
    sent' = false,
    exchanges' = 0,
    rotations' = 0,
  }

  action unchanged = all {
    status' = status,
    lease' = lease,
    fresh' = fresh,
    sent' = sent,
    exchanges' = exchanges,
    rotations' = rotations,
  }

  /// Claim the row while it is unleased. The SQL also requires status = 'active'.
  action claim: bool = all {
    (not(REQUIRE_ACTIVE) or status == "active") and lease == "none" and not(sent),
    status' = status,
    lease' = "held",
    fresh' = true,
    sent' = false,
    exchanges' = exchanges,
    rotations' = rotations,
  }

  /// The lease clock passes. The row still holds the same lease id.
  action expire: bool = all {
    lease == "held" and fresh,
    status' = status,
    lease' = lease,
    fresh' = false,
    sent' = sent,
    exchanges' = exchanges,
    rotations' = rotations,
  }

  /// Send the refresh token. One lease sends it once.
  action send: bool = all {
    status == "active" and lease == "held" and not(sent) and exchanges < 3,
    status' = status,
    lease' = lease,
    fresh' = fresh,
    sent' = true,
    exchanges' = exchanges + 1,
    rotations' = rotations,
  }

  /// Persist the rotation. Status must still be active and the lease id must match.
  /// Expiry of the lease is not part of this predicate.
  action save: bool = all {
    status == "active" and lease == "held" and sent and rotations < 2,
    status' = "active",
    lease' = "none",
    fresh' = true,
    sent' = false,
    exchanges' = exchanges,
    rotations' = rotations + 1,
  }

  /// The SQL matches an active row and the lease id. It does not require a send.
  /// authorizeMcp marks needs_reauth for a held lease unless it aborted before
  /// the request, or the agent grant was revoked.
  action needsReauth: bool = all {
    status == "active" and lease == "held",
    status' = "reauth",
    lease' = "none",
    fresh' = true,
    sent' = false,
    exchanges' = exchanges,
    rotations' = rotations,
  }

  /// Abort before the token request. The SQL matches the lease id only;
  /// authorizeMcp calls it only while the row is still active and unsent.
  action release: bool = all {
    status == "active" and lease == "held" and not(sent),
    status' = status,
    lease' = "none",
    fresh' = true,
    sent' = false,
    exchanges' = exchanges,
    rotations' = rotations,
  }

  /// A waiter closes an expired lease. The SQL matches revision and lease id;
  /// authorizeMcp checks lease_expires_at before calling it.
  action stale: bool = all {
    lease == "held" and not(fresh),
    status' = "reauth",
    lease' = "none",
    fresh' = true,
    sent' = false,
    exchanges' = exchanges,
    rotations' = rotations,
  }

  /// Local revoke clears the lease. A later save no longer matches.
  action revoke: bool = all {
    status != "revoked",
    status' = "revoked",
    lease' = "none",
    fresh' = true,
    sent' = false,
    exchanges' = exchanges,
    rotations' = rotations,
  }

  action step = any {
    claim,
    expire,
    send,
    save,
    needsReauth,
    release,
    stale,
    revoke,
    unchanged,
  }

  /// needs_reauth and revoked clear the lease, and the row does not return to active.
  invariant terminalClearsLease =
    (status == "active") or (lease == "none" and not(sent))

  /// One in-flight send per saved rotation. A failed send is the extra one, and it is not saved.
  invariant noRefreshReplay = exchanges <= rotations + 1

  /// A rotation is stored only from an active leased row, so a terminal row cannot gain one.
  invariant rotationFollowsSend = rotations <= exchanges
}

module oauth_refresh {
  import refresh_logic(REQUIRE_ACTIVE = true).*

  run claimThenSaveTest = init.then(claim).then(send).then(save).then(all {
    assert(status == "active"),
    assert(lease == "none"),
    assert(rotations == 1),
    assert(exchanges == 1),
    status' = status,
    lease' = lease,
    fresh' = fresh,
    sent' = sent,
    exchanges' = exchanges,
    rotations' = rotations,
  })

  run expiredHolderCanStillSaveTest = init.then(claim).then(send).then(expire).then(save).then(all {
    assert(rotations == 1),
    assert(status == "active"),
    status' = status,
    lease' = lease,
    fresh' = fresh,
    sent' = sent,
    exchanges' = exchanges,
    rotations' = rotations,
  })

  run staleBlocksSaveTest = init.then(claim).then(send).then(expire).then(stale).then(all {
    assert(status == "reauth"),
    assert(lease == "none"),
    assert(rotations == 0),
    status' = status,
    lease' = lease,
    fresh' = fresh,
    sent' = sent,
    exchanges' = exchanges,
    rotations' = rotations,
  })

  run revokeBlocksSaveTest = init.then(claim).then(send).then(revoke).then(all {
    assert(status == "revoked"),
    assert(rotations == 0),
    status' = status,
    lease' = lease,
    fresh' = fresh,
    sent' = sent,
    exchanges' = exchanges,
    rotations' = rotations,
  })
}

/// Claim no longer requires an active row, so a revoked row can take a lease.
module oauth_refresh_unfenced {
  import refresh_logic(REQUIRE_ACTIVE = false).*
}
