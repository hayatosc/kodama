// MCP OAuth token refresh, after the provider has answered.
//
// exchange records the provider's answer: the refresh token may already have
// rotated, and the scope string may carry a leading or trailing space. decide
// then saves that answer or marks the credential needs_reauth and keeps the
// old refresh token. DROP_EMPTY is the repaired policy: a space is a separator,
// not a scope. The historical policy treats that empty split token as a scope
// the grant did not include, so a padded answer is discarded.
module scope_logic {
  const DROP_EMPTY: bool

  var phase: str
  var padded: bool
  var escalated: bool
  var saved: bool
  var reauth: bool

  action init = all {
    phase' = "active",
    padded' = false,
    escalated' = false,
    saved' = false,
    reauth' = false,
  }

  action exchange(pad: bool, escalate: bool): bool = all {
    phase == "active",
    phase' = "exchanged",
    padded' = pad,
    escalated' = escalate,
    saved' = false,
    reauth' = false,
  }

  pure def within_grant(pad: bool, escalate: bool): bool =
    not(escalate) and (DROP_EMPTY or not(pad))

  action decide: bool = all {
    phase == "exchanged",
    phase' = "settled",
    padded' = padded,
    escalated' = escalated,
    saved' = within_grant(padded, escalated),
    reauth' = not(within_grant(padded, escalated)),
  }

  action idle: bool = all {
    phase == "settled",
    phase' = phase,
    padded' = padded,
    escalated' = escalated,
    saved' = saved,
    reauth' = reauth,
  }

  action step = {
    nondet pad = oneOf(Set(false, true))
    nondet escalate = oneOf(Set(false, true))
    any {
      exchange(pad, escalate),
      decide,
      idle,
    }
  }

  /// A settled reauth means the provider named a scope outside the grant.
  /// Surrounding spaces are not such a scope.
  invariant paddingIsNotEscalation =
    phase != "settled" or not(reauth) or escalated

  /// A saved refresh is the rotated one, and a real escalation is not saved.
  invariant rotationMatchesDecision =
    phase != "settled" or (saved != reauth and (escalated implies reauth))
}

module oauth_scope {
  import scope_logic(DROP_EMPTY = true).*

  run paddingSavesRotationTest = init.then(exchange(true, false)).then(decide).then(all {
    assert(saved),
    assert(not(reauth)),
    phase' = phase,
    padded' = padded,
    escalated' = escalated,
    saved' = saved,
    reauth' = reauth,
  })

  run escalationDropsRotationTest = init.then(exchange(false, true)).then(decide).then(all {
    assert(not(saved)),
    assert(reauth),
    phase' = phase,
    padded' = padded,
    escalated' = escalated,
    saved' = saved,
    reauth' = reauth,
  })

  run cleanScopeSavesRotationTest = init.then(exchange(false, false)).then(decide).then(all {
    assert(saved),
    assert(not(reauth)),
    phase' = phase,
    padded' = padded,
    escalated' = escalated,
    saved' = saved,
    reauth' = reauth,
  })
}

module oauth_scope_historical {
  import scope_logic(DROP_EMPTY = false).*
}
