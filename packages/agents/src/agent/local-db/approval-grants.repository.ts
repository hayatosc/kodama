import type { ResolveDeferredCallRequest } from '../../protocol.ts'
import type { LocalDb } from './local.ts'

type Scope = NonNullable<ResolveDeferredCallRequest['scope']>
interface Offer {
  key: string
  target: string
  version: number
  session: number
  scope?: Scope
  until?: number
}

const sessionKey = 'kodama:approval-session'
const offerKey = (id: string) => `kodama:approval-offer:${id}`
const grantKey = (key: string) => `kodama:approval-grant:${key}`
const session = (db: LocalDb) => db.kv.get<number>(sessionKey) ?? 0

export function endApprovalSession(db: LocalDb) {
  db.kv.put(sessionKey, session(db) + 1)
}

export function offerApproval(
  db: LocalDb,
  id: string,
  key: string,
  target: string,
  version: number,
) {
  if (!db.kv.get(offerKey(id)))
    db.kv.put(offerKey(id), { key, target, version, session: session(db) } satisfies Offer)
}

export function approvalTarget(db: LocalDb, id: string, version: number) {
  const offer = db.kv.get<Offer>(offerKey(id))
  return offer?.version === version && offer.session === session(db) ? offer.target : undefined
}

export function decideScope(
  db: LocalDb,
  request: ResolveDeferredCallRequest,
  version: number,
  alreadyDecided: boolean,
  now: number,
) {
  const { approvalId, scope = 'once' } = request
  const key = offerKey(approvalId)
  const offer = db.kv.get<Offer>(key)
  if (alreadyDecided) {
    if ((offer?.scope ?? 'once') !== scope) throw new Error('approval_scope_conflict')
    return
  }
  if (scope === 'once') return
  if (
    request.decision !== 'approve' ||
    !offer ||
    offer.version !== version ||
    offer.session !== session(db)
  )
    throw new Error('approval_scope_unavailable')
  db.kv.put(key, { ...offer, scope, until: now + 86_400_000 } satisfies Offer)
}

// A decision does not create a reusable grant until its exact call consumes it.
export function activateGrant(db: LocalDb, id: string) {
  const offer = db.kv.get<Offer>(offerKey(id))
  if (offer?.scope && offer.scope !== 'once') db.kv.put(grantKey(offer.key), offer)
}

export function hasGrant(
  db: LocalDb,
  key: string,
  version: number,
  now: number,
  continuation?: string,
) {
  if (continuation) {
    const offer = db.kv.get<Offer>(offerKey(continuation))
    if (
      !offer?.scope ||
      offer.key !== key ||
      offer.session !== session(db) ||
      offer.version !== version
    )
      return false
  }
  const grant = db.kv.get<Offer>(grantKey(key))
  return (
    grant?.version === version &&
    (grant.scope === 'always' ||
      (grant.scope === 'session' && grant.session === session(db) && (grant.until ?? 0) > now))
  )
}
