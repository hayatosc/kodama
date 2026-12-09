// One MCP tool call against one grant.
//
// createMcpCall checks the selection, the agent grant, and the applied pin
// before tools/call. The product checks them again after a refresh yield.
// This model is one step: it says whether a call may start from the current
// grant and pin. It does not interleave that yield. A yield that rotates the
// refresh token is the refresh-fence model.
// mcpSecret refuses a credential whose status is not active, so needs_reauth
// and revoked cannot supply a bearer. Unpin is a selection or policy change
// that no longer lists this tool. grantActive also covers a later reconnect.
//
// REQUIRE_GRANT is the repaired call. The ungranted module drops it.
module call_logic {
  const REQUIRE_GRANT: bool

  var grant: str
  var pinned: bool
  var calls: int
  var illegal: bool

  action init = all {
    grant' = "none",
    pinned' = false,
    calls' = 0,
    illegal' = false,
  }

  action unchanged = all {
    grant' = grant,
    pinned' = pinned,
    calls' = calls,
    illegal' = illegal,
  }

  /// Assign an active grant and pin the tool. A revoked row can be connected again.
  action grantActive: bool = all {
    grant != "active",
    grant' = "active",
    pinned' = true,
    calls' = calls,
    illegal' = illegal,
  }

  /// Disconnect. The envelope and the grant are gone.
  action revoke: bool = all {
    grant != "none",
    grant' = "revoked",
    pinned' = false,
    calls' = calls,
    illegal' = illegal,
  }

  /// The token endpoint or the resource rejected the credential.
  action reauth: bool = all {
    grant == "active",
    grant' = "reauth",
    pinned' = pinned,
    calls' = calls,
    illegal' = illegal,
  }

  /// The applied settings no longer list this tool, or the policy denies it.
  action unpin: bool = all {
    pinned,
    grant' = grant,
    pinned' = false,
    calls' = calls,
    illegal' = illegal,
  }

  /// tools/call from the current grant and pin. Not the check after a refresh yield.
  action call: bool = all {
    calls < 2 and (not(REQUIRE_GRANT) or (grant == "active" and pinned)),
    grant' = grant,
    pinned' = pinned,
    calls' = calls + 1,
    illegal' = if (grant == "active" and pinned) illegal else true,
  }

  action step = any {
    grantActive,
    revoke,
    reauth,
    unpin,
    call,
    unchanged,
  }

  /// No tools/call runs without an active grant and a pin that still matches.
  invariant noUngrantedCall = not(illegal)

  run grantedCallTest = init.then(grantActive).then(call).then(all {
    assert(calls == 1),
    assert(not(illegal)),
    assert(grant == "active"),
    grant' = grant,
    pinned' = pinned,
    calls' = calls,
    illegal' = illegal,
  })

  run revokeThenStopTest = init.then(grantActive).then(call).then(revoke).then(all {
    assert(grant == "revoked"),
    assert(not(pinned)),
    assert(calls == 1),
    grant' = grant,
    pinned' = pinned,
    calls' = calls,
    illegal' = illegal,
  })

  run reauthLeavesTheGrantInactiveTest = init.then(grantActive).then(reauth).then(all {
    assert(grant == "reauth"),
    assert(calls == 0),
    assert(not(illegal)),
    grant' = grant,
    pinned' = pinned,
    calls' = calls,
    illegal' = illegal,
  })

  run unpinStopsTheNextCallTest = init.then(grantActive).then(unpin).then(all {
    assert(not(pinned)),
    assert(calls == 0),
    assert(not(illegal)),
    grant' = grant,
    pinned' = pinned,
    calls' = calls,
    illegal' = illegal,
  })

  run reconnectAfterRevokeTest = init.then(grantActive).then(revoke).then(grantActive).then(call).then(all {
    assert(grant == "active"),
    assert(pinned),
    assert(calls == 1),
    assert(not(illegal)),
    grant' = grant,
    pinned' = pinned,
    calls' = calls,
    illegal' = illegal,
  })
}

module mcp_call {
  import call_logic(REQUIRE_GRANT = true).*
}

/// A call no longer requires an active grant and a pin.
module mcp_call_ungranted {
  import call_logic(REQUIRE_GRANT = false).*
}
