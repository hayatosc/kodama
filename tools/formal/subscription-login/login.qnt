// ChatGPT subscription finish, one login row.
//
// The actions are the predicates in
// packages/agents/src/domains/credentials/queries/insert_subscription_login_claim.sql,
// update_subscription_login_exchange.sql, update_subscription_login_posted.sql,
// update_subscription_login_credential.sql, delete_subscription_login_claim.sql,
// delete_subscription_login_refusal.sql, and update_subscription_login_abandon.sql,
// in the order finishSubscriptionLogin runs them.
// Takeover requires a stale claim that has not started an exchange and has not kept tokens.
// exchange_started_at is recorded before the post, so a start that runs out of time can still
// release. posted_at is the post. The generic delete requires it and abandoned_at to be null. A refusal
// that did not spend the code uses the refusal delete. A post that may have spent the code is
// sealed or abandoned, and is not deleted.
// REPAIR is that policy. The historical module is the old SQL: the generic delete ignores the
// post, and keeping tokens ignores abandoned_at.
module login_logic {
  const REPAIR: bool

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

  /// Delete the row before a spent post. A refused post uses the same delete in the model;
  /// the SQL splits that refusal into its own statement once posted_at is set.
  /// The historical module drops `not(spent)`, so a spent post can be deleted and posted again.
  action releaseUnsent: bool = all {
    holder and not(sealed),
    not(REPAIR) or not(spent),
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

  /// Keep the tokens under the same claim. The historical module also keeps an abandoned login.
  action seal: bool = all {
    spent and holder and not(sealed),
    not(REPAIR) or not(abandoned),
    holder' = holder,
    stale' = stale,
    recorded' = recorded,
    sent' = sent,
    spent' = spent,
    sealed' = true,
    abandoned' = abandoned,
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
}

module subscription_login_historical {
  import login_logic(REPAIR = false).*
}

module subscription_login {
  import login_logic(REPAIR = true).*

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
