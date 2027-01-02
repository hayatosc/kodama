// MCP OAuth callback, one transaction row.
//
// The actions are the predicates in
// packages/agents/src/domains/mcp/authorization/queries/update_claim_mcp_oauth_transaction.sql,
// update_complete_mcp_oauth_transaction.sql, update_fail_mcp_oauth_transaction.sql,
// and update_expire_mcp_oauth_transaction.sql, in the order completeMcpOAuth runs them.
// The authorization code is posted only after a pending row has been claimed, and
// completion also requires the server revision captured at start.
module oauth_callback {
  var phase: str
  var sent: bool
  var serverOk: bool
  var claims: int

  action init = all {
    phase' = "pending",
    sent' = false,
    serverOk' = true,
    claims' = 0,
  }

  action unchanged = all {
    phase' = phase,
    sent' = sent,
    serverOk' = serverOk,
    claims' = claims,
  }

  /// Claim the callback once, for a code exchange. The SQL also requires expires_at
  /// still in the future. expire is that fence: afterwards the row is not pending.
  action claimCode: bool = all {
    phase == "pending",
    phase' = "exchanging",
    sent' = sent,
    serverOk' = serverOk,
    claims' = claims + 1,
  }

  /// Claim the callback once, for a denial. The same pending and expiry fence as
  /// claimCode. The code is not posted.
  action claimDeny: bool = all {
    phase == "pending",
    phase' = "denied",
    sent' = false,
    serverOk' = serverOk,
    claims' = claims + 1,
  }

  /// Post the authorization code. The row is already exchanging.
  action send: bool = all {
    phase == "exchanging" and not(sent),
    phase' = phase,
    sent' = true,
    serverOk' = serverOk,
    claims' = claims,
  }

  /// The server revision still matches the one stored at start.
  action complete: bool = all {
    phase == "exchanging" and sent and serverOk,
    phase' = "completed",
    sent' = sent,
    serverOk' = serverOk,
    claims' = claims,
  }

  /// The exchange failed, or its acknowledgement was a failure of the exchanging row.
  action markFailed: bool = all {
    phase == "exchanging",
    phase' = "reauth",
    sent' = sent,
    serverOk' = serverOk,
    claims' = claims,
  }

  /// A pending or exchanging row passed its deadline.
  action expire: bool = all {
    phase == "pending" or phase == "exchanging",
    phase' = "reauth",
    sent' = sent,
    serverOk' = serverOk,
    claims' = claims,
  }

  /// The server revision moved. Completion no longer matches.
  action rebind: bool = all {
    serverOk,
    phase' = phase,
    sent' = sent,
    serverOk' = false,
    claims' = claims,
  }

  action step = any {
    claimCode,
    claimDeny,
    send,
    complete,
    markFailed,
    expire,
    rebind,
    unchanged,
  }

  /// A callback is claimed at most once.
  invariant singleClaim = claims <= 1

  /// Completion stored a code that was posted, and a denial never posted one.
  invariant codeFollowsClaim =
    (phase != "completed" or sent) and (phase != "denied" or not(sent))

  /// A posted code is not posted again. sent stays true, and claim cannot return to pending.
  invariant noReplay = not(sent) or (phase == "exchanging" or phase == "completed" or phase == "reauth")

  run completeOnceTest = init.then(claimCode).then(send).then(complete).then(all {
    assert(phase == "completed"),
    assert(sent),
    assert(claims == 1),
    phase' = phase,
    sent' = sent,
    serverOk' = serverOk,
    claims' = claims,
  })

  run denyDoesNotSendTest = init.then(claimDeny).then(all {
    assert(phase == "denied"),
    assert(not(sent)),
    assert(claims == 1),
    phase' = phase,
    sent' = sent,
    serverOk' = serverOk,
    claims' = claims,
  })

  run rebindBlocksCompleteTest = init.then(claimCode).then(send).then(rebind).then(markFailed).then(all {
    assert(phase == "reauth"),
    assert(sent),
    assert(not(serverOk)),
    phase' = phase,
    sent' = sent,
    serverOk' = serverOk,
    claims' = claims,
  })
}
