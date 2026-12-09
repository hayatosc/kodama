// ChatGPT subscription finish, one login row.
//
// The actions are the predicates in
// packages/agents/src/credentials/queries/insert_subscription_login_claim.sql,
// update_subscription_login_exchange.sql, update_subscription_login_credential.sql,
// delete_subscription_login_claim.sql, and update_subscription_login_abandon.sql,
// in the order finishSubscriptionLogin runs them.
// Takeover requires a stale claim that has not started an exchange and has not kept tokens.
// The authorization code is posted at most once. A release before that post deletes the row
// so a later finish can claim it. After the post, the row is sealed or abandoned.
module subscription_login {
  var holder: bool
  var stale: bool
  var recorded: bool
  var sent: bool
  var sealed: bool
  var abandoned: bool
  var sends: int

  action init = all {
    holder' = false,
    stale' = false,
    recorded' = false,
    sent' = false,
    sealed' = false,
    abandoned' = false,
    sends' = 0,
  }

  action unchanged = all {
    holder' = holder,
    stale' = stale,
    recorded' = recorded,
    sent' = sent,
    sealed' = sealed,
    abandoned' = abandoned,
    sends' = sends,
  }

  /// The claim clock passes. Another finish may take the row over until an exchange is recorded.
  action age: bool = all {
    holder and not(recorded) and not(stale),
    holder' = holder,
    stale' = true,
    recorded' = recorded,
    sent' = sent,
    sealed' = sealed,
    abandoned' = abandoned,
    sends' = sends,
  }

  /// Insert, or take over a stale claim. A started exchange or a kept credential blocks this.
  action claim: bool = all {
    not(recorded) and not(sealed) and (not(holder) or stale),
    holder' = true,
    stale' = false,
    recorded' = false,
    sent' = sent,
    sealed' = sealed,
    abandoned' = false,
    sends' = sends,
  }

  /// Record that this claim is about to post the code. Takeover stops matching.
  action recordStart: bool = all {
    holder and not(recorded) and not(sealed),
    holder' = holder,
    stale' = false,
    recorded' = true,
    sent' = sent,
    sealed' = sealed,
    abandoned' = abandoned,
    sends' = sends,
  }

  /// Post the code. One login does this once.
  action send: bool = all {
    holder and recorded and not(sent) and not(sealed) and not(abandoned),
    holder' = holder,
    stale' = stale,
    recorded' = recorded,
    sent' = true,
    sealed' = sealed,
    abandoned' = abandoned,
    sends' = sends + 1,
  }

  /// The start was recorded and the code was not posted. Deleting the row lets a later claim post it.
  action releaseUnsent: bool = all {
    holder and not(sealed) and not(sent),
    holder' = false,
    stale' = false,
    recorded' = false,
    sent' = false,
    sealed' = false,
    abandoned' = false,
    sends' = sends,
  }

  /// The provider may have spent the code. Later finishes ask to sign in again.
  action abandon: bool = all {
    sent and not(sealed),
    holder' = holder,
    stale' = stale,
    recorded' = recorded,
    sent' = sent,
    sealed' = sealed,
    abandoned' = true,
    sends' = sends,
  }

  /// Keep the tokens under the same claim.
  action seal: bool = all {
    sent and holder and not(sealed) and not(abandoned),
    holder' = holder,
    stale' = stale,
    recorded' = recorded,
    sent' = sent,
    sealed' = true,
    abandoned' = false,
    sends' = sends,
  }

  action step = any {
    age,
    claim,
    recordStart,
    send,
    releaseUnsent,
    abandon,
    seal,
    unchanged,
  }

  /// The code is posted at most once.
  invariant singleSend = sends <= 1

  /// A kept credential was posted, and an abandoned login was posted and was not kept.
  invariant sealOrAbandonFollowsSend =
    (not(sealed) or (sent and not(abandoned))) and (not(abandoned) or (sent and not(sealed)))

  /// Takeover cannot start a second post. A recorded exchange is not claimable.
  invariant noSecondPost = not(recorded and sealed) or sends == 1

  run sealOnceTest = init.then(claim).then(recordStart).then(send).then(seal).then(all {
    assert(sealed),
    assert(sends == 1),
    assert(not(abandoned)),
    holder' = holder,
    stale' = stale,
    recorded' = recorded,
    sent' = sent,
    sealed' = sealed,
    abandoned' = abandoned,
    sends' = sends,
  })

  run takeoverBeforeStartTest = init.then(claim).then(age).then(claim).then(recordStart).then(send).then(all {
    assert(sends == 1),
    assert(recorded),
    holder' = holder,
    stale' = stale,
    recorded' = recorded,
    sent' = sent,
    sealed' = sealed,
    abandoned' = abandoned,
    sends' = sends,
  })

  run releaseUnsentAllowsAnotherTest =
    init.then(claim).then(recordStart).then(releaseUnsent).then(claim).then(recordStart).then(send).then(all {
      assert(sends == 1),
      assert(sent),
      holder' = holder,
      stale' = stale,
      recorded' = recorded,
      sent' = sent,
      sealed' = sealed,
      abandoned' = abandoned,
      sends' = sends,
    })
}
