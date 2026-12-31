import { reviewParts } from './engine-diff.mjs'
import { followUpPrompt, initialPrompt, listed, systemPrompt } from './engine-prompts.mjs'
import { repository, tools } from './engine-tools.mjs'
import { changes, report } from './review.mjs'

const user = (content) => ({ role: 'user', content, timestamp: Date.now() })
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0
const invalid = (text) => ({ text, isError: true })

function record(items, files, findings) {
  if (!Array.isArray(items) || !items.length) return invalid('Expected a nonempty findings array.')
  const rejected = []
  for (const [index, item] of items.entries()) {
    const { path, line, side, severity, message } = item ?? {}
    if (
      !['LEFT', 'RIGHT'].includes(side) ||
      !files.get(path)?.lines[side].has(line) ||
      !['low', 'medium', 'high'].includes(severity) ||
      !nonempty(message)
    ) {
      rejected.push(index + 1)
      continue
    }
    findings.push({ path, line, side, severity, message: message.trim() })
  }
  const saved = `Recorded ${items.length - rejected.length}.`
  if (rejected.length)
    return invalid(
      `${saved} Not recorded (1-based): ${rejected.join(', ')}. Resubmit only those entries with a changed path, line and side in this part, a severity and a nonempty message.`,
    )
  return { text: saved }
}

function coverage(part, phase, repo) {
  const files = new Map(part.files.map((file) => [file.path, file]))
  const required = part.files.filter((file) => file.hunks.length)
  const unread = new Set(
    required.filter(
      (file) => repo.modified(file.path) && file.hunks.some(({ RIGHT }) => RIGHT[0] > 0),
    ),
  )
  const checked = new Set()
  const findings = []

  function finish(args) {
    if (phase === 'initial') {
      if (unread.size)
        return `You have not opened these files at their changed lines:\n${listed([...unread].map((f) => `${f.path}:${f.hunks[0].RIGHT.join('-')}`))}\nRead them at the head with the code around the change, report the problems you find, then call finish again.`
    } else if (phase === 'trace') {
      if (Array.isArray(args.suspects)) {
        for (const suspect of args.suspects) {
          const { place, failure, checked: evidence, outcome } = suspect ?? {}
          if (
            ![place, failure, evidence].every(nonempty) ||
            !['reported', 'prevented'].includes(outcome)
          )
            continue
          if (outcome === 'prevented' && (failure.trim() === '-' || evidence.trim() === '-'))
            continue
          checked.add(JSON.stringify([place.trim(), failure.trim(), evidence.trim(), outcome]))
        }
      }
      if (checked.size < part.minimum)
        return `The suspects record has ${checked.size} distinct complete entries; at least ${part.minimum} are needed. Think of further, different ways it fails, settle each in the code, report the real ones, then call finish with the additional entries.`
    } else {
      if (Array.isArray(args.files)) {
        for (const entry of args.files) {
          if (
            files.has(entry?.file) &&
            nonempty(entry.untested) &&
            nonempty(entry.text_and_structure) &&
            Array.isArray(entry.risks) &&
            entry.risks.every((risk) => nonempty(risk?.risk) && nonempty(risk?.settled))
          )
            checked.add(entry.file)
        }
      }
      const missing = required.filter((f) => !checked.has(f.path))
      if (missing.length)
        return `The files record has no complete entry for these changed files:\n${listed(missing.map((f) => f.path))}\nExamine them, report what you find, then call finish with risks, untested and text_and_structure for these files.`
    }
  }

  function execute(call, canFinish) {
    const args = call.arguments
    const tool = tools.find((tool) => tool.name === call.name)
    if (!tool) throw new Error(`Incomplete ${phase} review: unsupported tool`)
    if (
      call.argumentsError ||
      !args ||
      typeof args !== 'object' ||
      Array.isArray(args) ||
      Object.keys(args).some((key) => !Object.hasOwn(tool.parameters.properties, key))
    )
      return invalid(
        'Invalid arguments. Use the declared fields only. Send findings through report.',
      )
    if (call.name === 'report') return record(args.findings, files, findings)
    if (call.name === 'finish') {
      if (!canFinish) return invalid('Call finish last, after correcting any rejected reports.')
      const missing = finish(args)
      return missing ? invalid(missing) : { text: 'Review step complete.', finished: true }
    }
    const result = repo.lookup(call.name, args)
    const file = files.get(result.headPath)
    if (file?.hunks.some(({ RIGHT: [a, b] }) => result.start <= b && result.end >= a))
      unread.delete(file)
    return result
  }
  return { findings, execute }
}

async function inspect({ complete, repo, part, phase, history = [], prompt }) {
  const messages = [...history, user(prompt)]
  const { findings, execute } = coverage(part, phase, repo)
  let reminders = 0,
    refusals = 0
  for (let turn = 0; turn < 100; turn++) {
    const request = { systemPrompt, messages: [...messages], tools }
    // Leave room for model settings under the review-turn service's 4 MiB limit.
    if (messages.length > 512 || Buffer.byteLength(JSON.stringify(request)) > 4_000_000) break
    const answer = await complete(request)
    if (!['toolUse', 'stop', 'length'].includes(answer.stopReason))
      throw new Error(`Incomplete ${phase} review: model stopped`)
    messages.push(answer)
    const calls = answer.content.filter((item) => item.type === 'toolCall')
    if (!calls.length) {
      if (++reminders > 5) break
      messages.push(
        user(
          'This step is not finished. Record every problem with the report tool, then call finish. Do not write the findings as text.',
        ),
      )
      continue
    }
    let rejected = false
    for (const [i, call] of calls.entries()) {
      const result = execute(
        call,
        !rejected && i === calls.length - 1 && answer.stopReason !== 'length',
      )
      messages.push({
        role: 'toolResult',
        toolCallId: call.id,
        toolName: call.name,
        content: [{ type: 'text', text: result.text }],
        isError: !!result.isError,
        timestamp: Date.now(),
      })
      if (result.finished) return { findings, messages }
      if (call.name === 'report' && result.isError) rejected = true
      if (call.name === 'finish' && ++refusals > 2)
        throw new Error(`Incomplete ${phase} review: missing coverage`)
    }
  }
  throw new Error(`Incomplete ${phase} review: conversation limit`)
}

async function together(tasks) {
  const results = await Promise.allSettled(tasks)
  const failure = results.find((result) => result.status === 'rejected')
  if (failure) throw failure.reason
  return results.map((result) => result.value)
}

export async function runReview({ base, head, complete, progress, ci }) {
  if (
    ![base, head].every(
      (rev) => typeof rev === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(rev),
    )
  )
    throw new Error('Expected full commit IDs')
  const files = changes(base, head)
  const parts = reviewParts(files)
  const repo = repository(base, head, files)
  const largest = parts.toSorted((a, b) => b.size - a.size)[0]
  await progress('initial')
  let tracing, sweeping
  async function reviewPart(part) {
    const first = await inspect({
      complete,
      repo,
      part,
      phase: 'initial',
      prompt: initialPrompt(parts, part, ci),
    })
    const phases = part === largest ? ['trace', 'sweep', 'trace'] : ['trace', 'sweep']
    const branches = await together(
      phases.map(async (phase) => {
        tracing ??= progress('trace')
        await tracing
        if (phase === 'sweep') {
          sweeping ??= progress('sweep')
          await sweeping
        }
        return inspect({
          complete,
          repo,
          part,
          phase,
          history: first.messages,
          prompt: followUpPrompt(part, phase, first.findings),
        })
      }),
    )
    return {
      findings: first.findings.concat(branches[0].findings, branches[1].findings),
      extra: branches[2]?.findings ?? [],
    }
  }
  const results = []
  for (let i = 0; i < parts.length; i += 3)
    results.push(...(await together(parts.slice(i, i + 3).map(reviewPart))))
  return report(base, head, [
    ...results.flatMap((r) => r.findings),
    ...results.flatMap((r) => r.extra),
  ])
}
