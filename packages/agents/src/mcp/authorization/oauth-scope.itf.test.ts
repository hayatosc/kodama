/**
 * Replays Quint's OAuth scope traces against `oauthScopeWithinGrant`.
 *
 * The repaired model drops empty tokens, so surrounding spaces are not a scope
 * the grant omitted. The historical model treats that empty token as an
 * escalation; the code does not.
 *
 * @module
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vite-plus/test'
import { readReplayTraces } from '../../testing/itf.ts'
import type { ItfTrace } from '../../testing/itf.ts'
import { oauthScopeWithinGrant } from './oauth-http.ts'

const directory = join(dirname(fileURLToPath(import.meta.url)), '../../testing/itf-traces')

function traces(name: string): ItfTrace[] {
  const document: unknown = JSON.parse(readFileSync(join(directory, name), 'utf8'))
  return readReplayTraces(document)
}

/** The scope string Quint's `pad` and `escalate` picks stand for. */
function returnedScope(pad: boolean, escalate: boolean): string {
  const body = escalate ? 'read admin' : 'read'
  return pad ? ` ${body} ` : body
}

function decision(pad: boolean, escalate: boolean): { saved: boolean; reauth: boolean } {
  const saved = oauthScopeWithinGrant('read', returnedScope(pad, escalate))
  return { saved, reauth: !saved }
}

function pick(trace: ItfTrace, name: string): boolean {
  const exchange = trace.steps.find((step) => step.action === 'exchange')
  const value = exchange?.picks[name]
  if (value === undefined) throw new Error(`seed ${trace.seed} did not pick ${name}`)
  return value
}

describe('OAuth scope ITF replay', () => {
  it('saves a padded scope and drops a real escalation, for every trace', () => {
    for (const trace of traces('oauth-scope.json')) {
      const outcome = decision(pick(trace, 'pad'), pick(trace, 'escalate'))
      for (const step of trace.steps) {
        if (step.vars.phase !== 'settled') continue
        expect(outcome, `seed ${trace.seed}`).toEqual({
          saved: step.vars.saved,
          reauth: step.vars.reauth,
        })
      }
    }
  })

  it('disagrees with the historical model only where a space was treated as a scope', () => {
    const diverged: number[] = []
    for (const trace of traces('oauth-scope-historical.json')) {
      const pad = pick(trace, 'pad')
      const escalate = pick(trace, 'escalate')
      const outcome = decision(pad, escalate)
      const settled = trace.steps.find((step) => step.vars.phase === 'settled')
      if (settled === undefined) throw new Error(`seed ${trace.seed} never settled`)
      const model = { saved: settled.vars.saved, reauth: settled.vars.reauth }
      if (pad && !escalate) {
        expect(model).toEqual({ saved: false, reauth: true })
        expect(outcome).toEqual({ saved: true, reauth: false })
        diverged.push(trace.seed)
      } else {
        expect(outcome, `seed ${trace.seed}`).toEqual(model)
      }
    }
    expect(diverged.length).toBeGreaterThan(0)
  })
})
