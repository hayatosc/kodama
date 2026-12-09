// The refresh request yields inside exchangeMcpToken, between the lease claim and the save.
//
// authorizeMcp claims the lease, then awaits the token endpoint, then
// saveMcpCredentialRefresh. disconnectMcp can erase the secret during that
// await. The save statement requires status active and the same lease, so a
// revoke makes the save match no row. The credential stays revoked.
//
// SEE_REVOKE is that statement. The ignoring module saves anyway and writes
// the row back to active while the revocation is still sealed.
module await_logic {
  const SEE_REVOKE: bool

  var status: str
  var place: str
  var sealed: bool
  var rotations: int

  action init = all {
    status' = "active",
    place' = "idle",
    sealed' = false,
    rotations' = 0,
  }

  action unchanged = all {
    status' = status,
    place' = place,
    sealed' = sealed,
    rotations' = rotations,
  }

  /// claimMcpCredentialLease. One active row, no lease.
  action claim: bool = all {
    status == "active" and place == "idle" and not(sealed),
    status' = status,
    place' = "leased",
    sealed' = sealed,
    rotations' = rotations,
  }

  /// The request is inside exchangeMcpToken. The lease is held across the await.
  action beginExchange: bool = all {
    status == "active" and place == "leased" and not(sealed),
    status' = status,
    place' = "awaiting",
    sealed' = sealed,
    rotations' = rotations,
  }

  /// disconnectMcp erases the secret. An in-flight exchange is still awaiting.
  action revoke: bool = all {
    not(sealed),
    status' = "revoked",
    place' = place,
    sealed' = true,
    rotations' = rotations,
  }

  /// saveMcpCredentialRefresh. The repaired statement requires an active row.
  action resumeSave: bool = all {
    place == "awaiting" and rotations < 2 and (SEE_REVOKE implies not(sealed)),
    status' = "active",
    place' = "idle",
    sealed' = sealed,
    rotations' = rotations + 1,
  }

  action step = any {
    claim,
    beginExchange,
    revoke,
    resumeSave,
    unchanged,
  }

  /// A revocation is not undone by the save that was already in flight.
  invariant revokedStays = not(sealed) or status == "revoked"

  run saveRotatesTest = init.then(claim).then(beginExchange).then(resumeSave).then(all {
    assert(status == "active"),
    assert(place == "idle"),
    assert(rotations == 1),
    assert(not(sealed)),
    status' = status,
    place' = place,
    sealed' = sealed,
    rotations' = rotations,
  })

  run revokeDuringExchangeTest = init.then(claim).then(beginExchange).then(revoke).then(all {
    assert(place == "awaiting"),
    assert(sealed),
    assert(status == "revoked"),
    assert(rotations == 0),
    status' = status,
    place' = place,
    sealed' = sealed,
    rotations' = rotations,
  })
}

module refresh_await {
  import await_logic(SEE_REVOKE = true).*
}

/// The save ignores the revocation and writes the row back to active.
module refresh_await_ignoring {
  import await_logic(SEE_REVOKE = false).*
}
