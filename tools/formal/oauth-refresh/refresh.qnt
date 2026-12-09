// MCP OAuth refresh fence, one credential row.
//
// The actions are the predicates in
// packages/agents/src/mcp/authorization/queries/update_claim_mcp_credential_lease.sql,
// update_save_mcp_credential_refresh.sql, update_mark_mcp_credential_needs_reauth.sql,
// update_mark_mcp_credentials_stale_lease.sql, and update_erase_mcp_secret.sql,
// in the order authorizeMcp and disconnectMcp run them.
// A compare-and-swap is one action: the WHERE clause is the guard, and a lost
// race is an action that does not fire. Save does not read lease_expires_at;
// the holder may still commit after the lease clock has passed, until a stale
// mark or a revoke clears the lease.
module oauth_refresh {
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

  /// Claim the row only while it is active and unleased.
  action claim: bool = all {
    status == "active" and lease == "none" and not(sent),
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

  /// The provider's scope is outside the grant, or the outcome is unknown.
  /// The rotated refresh token is not stored.
  action needsReauth: bool = all {
    status == "active" and lease == "held" and sent,
    status' = "reauth",
    lease' = "none",
    fresh' = true,
    sent' = false,
    exchanges' = exchanges,
    rotations' = rotations,
  }

  /// The holder stopped before the token request. The lease is released.
  action release: bool = all {
    status == "active" and lease == "held" and not(sent),
    status' = status,
    lease' = "none",
    fresh' = true,
    sent' = false,
    exchanges' = exchanges,
    rotations' = rotations,
  }

  /// A waiter observes an expired lease and closes the row. No second send.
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
