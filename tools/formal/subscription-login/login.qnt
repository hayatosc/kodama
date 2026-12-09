// ChatGPT subscription finish, one login row.
//
// The actions are the predicates in
// packages/agents/src/credentials/queries/insert_subscription_login_claim.sql,
// update_subscription_login_exchange.sql, update_subscription_login_credential.sql,
// delete_subscription_login_claim.sql, and update_subscription_login_abandon.sql,
// in the order finishSubscriptionLogin runs them.
// Takeover requires a stale claim that has not started an exchange and has not kept tokens.
// A post the provider refused without spending the code deletes the row, so a later finish
// can post again. A post that may have spent the code is sealed or abandoned, and is not deleted.
module subscription_login {
  var holder: bool
  var stale: bool
  var recorded: bool
  var sent: bool
  var spent: bool
  var sealed: bool
  var abandoned: bool
  var posts: int
  var spentPosts: int

  action init = all {
    holder' = false,
    stale' = false,
    recorded' = false,
    sent' = false,
    spent' = false,
    sealed' = false,
    abandoned' = false,
    posts' = 0,
    spentPosts' = 0,
  }

  action unchanged = all {
    holder' = holder,
    stale' = stale,
    recorded' = recorded,
    sent' = sent,
    spent' = spent,
    sealed' = sealed,
    abandoned' = abandoned,
    posts' = posts,
    spentPosts' = spentPosts,
  }

  /// The claim clock passes. Another finish may take the row over until an exchange is recorded.
  action age: bool = all {
    holder and not(recorded) and not(stale),
    holder' = holder,
    stale' = true,
    recorded' = recorded,
    sent' = sent,
    spent' = spent,
    sealed' = sealed,
    abandoned' = abandoned,
    posts' = posts,
    spentPosts' = spentPosts,
  }

  /// Insert, or take over a stale claim. A started exchange or a kept credential blocks this.
  action claim: bool = all {
    not(recorded) and not(sealed) and (not(holder) or stale),
    holder' = true,
    stale' = false,
    recorded' = false,
    sent' = sent,
    spent' = spent,
    sealed' = sealed,
    abandoned' = false,
    posts' = posts,
    spentPosts' = spentPosts,
  }

  /// Record that this claim is about to post the code. Takeover stops matching.
  action recordStart: bool = all {
    holder and not(recorded) and not(sealed),
    holder' = holder,
    stale' = false,
    recorded' = true,
    sent' = sent,
    spent' = spent,
    sealed' = sealed,
    abandoned' = abandoned,
    posts' = posts,
    spentPosts' = spentPosts,
  }

  /// The provider answered 4xx and did not spend the code. Another finish may post it.
  action sendRefused: bool = all {
    holder and recorded and not(sent) and not(spent) and not(sealed) and not(abandoned) and posts < 3,
    holder' = holder,
    stale' = stale,
    recorded' = recorded,
    sent' = true,
    spent' = false,
    sealed' = sealed,
    abandoned' = abandoned,
    posts' = posts + 1,
    spentPosts' = spentPosts,
  }

  /// The provider may have spent the code: tokens, a lost answer, or invalid_grant.
  action sendSpent: bool = all {
    holder and recorded and not(sent) and not(spent) and not(sealed) and not(abandoned) and spentPosts < 2,
    holder' = holder,
    stale' = stale,
    recorded' = recorded,
    sent' = true,
    spent' = true,
    sealed' = sealed,
    abandoned' = abandoned,
    posts' = posts + 1,
    spentPosts' = spentPosts + 1,
  }

  /// Delete the row before a spent post. A refused post uses the same delete.
  action releaseUnsent: bool = all {
    holder and not(sealed) and not(spent),
    holder' = false,
    stale' = false,
    recorded' = false,
    sent' = false,
    spent' = false,
    sealed' = false,
    abandoned' = false,
    posts' = posts,
    spentPosts' = spentPosts,
  }

  /// The provider may have spent the code. Later finishes ask to sign in again.
  action abandon: bool = all {
    spent and not(sealed),
    holder' = holder,
    stale' = stale,
    recorded' = recorded,
    sent' = sent,
    spent' = spent,
    sealed' = sealed,
    abandoned' = true,
    posts' = posts,
    spentPosts' = spentPosts,
  }

  /// Keep the tokens under the same claim.
  action seal: bool = all {
    spent and holder and not(sealed) and not(abandoned),
    holder' = holder,
    stale' = stale,
    recorded' = recorded,
    sent' = sent,
    spent' = spent,
    sealed' = true,
    abandoned' = false,
    posts' = posts,
    spentPosts' = spentPosts,
  }

  action step = any {
    age,
    claim,
    recordStart,
    sendRefused,
    sendSpent,
    releaseUnsent,
    abandon,
    seal,
    unchanged,
  }

  /// A post that may have spent the code happens at most once.
  invariant oneSpentPost = spentPosts <= 1

  /// A kept credential spent the code and is not abandoned. An abandoned login spent it and was not kept.
  invariant sealOrAbandonFollowsSend =
    (not(sealed) or (spent and not(abandoned))) and (not(abandoned) or (spent and not(sealed)))

  /// A sealed login counts that one spent post.
  invariant noSecondPost = not(recorded and sealed) or spentPosts == 1

  run sealOnceTest = init.then(claim).then(recordStart).then(sendSpent).then(seal).then(all {
    assert(sealed),
    assert(spentPosts == 1),
    assert(not(abandoned)),
    holder' = holder,
    stale' = stale,
    recorded' = recorded,
    sent' = sent,
    spent' = spent,
    sealed' = sealed,
    abandoned' = abandoned,
    posts' = posts,
    spentPosts' = spentPosts,
  })

  run takeoverBeforeStartTest = init.then(claim).then(age).then(claim).then(recordStart).then(sendSpent).then(all {
    assert(spentPosts == 1),
    assert(recorded),
    holder' = holder,
    stale' = stale,
    recorded' = recorded,
    sent' = sent,
    spent' = spent,
    sealed' = sealed,
    abandoned' = abandoned,
    posts' = posts,
    spentPosts' = spentPosts,
  })

  run releaseUnsentAllowsAnotherTest =
    init.then(claim).then(recordStart).then(releaseUnsent).then(claim).then(recordStart).then(sendSpent).then(all {
      assert(spentPosts == 1),
      assert(spent),
      holder' = holder,
      stale' = stale,
      recorded' = recorded,
      sent' = sent,
      spent' = spent,
      sealed' = sealed,
      abandoned' = abandoned,
      posts' = posts,
      spentPosts' = spentPosts,
    })

  run refusedReleaseAllowsAnotherPostTest =
    init.then(claim).then(recordStart).then(sendRefused).then(releaseUnsent).then(claim).then(recordStart).then(sendSpent).then(seal).then(all {
      assert(posts == 2),
      assert(spentPosts == 1),
      assert(sealed),
      holder' = holder,
      stale' = stale,
      recorded' = recorded,
      sent' = sent,
      spent' = spent,
      sealed' = sealed,
      abandoned' = abandoned,
      posts' = posts,
      spentPosts' = spentPosts,
    })
}
