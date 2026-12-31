import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { FakeCall } from './boot.ts'

const port = Number(process.env.FAKE_PROVIDER_PORT ?? 4010)

interface ProviderState {
  delayMs: number
  hold: boolean
  failNext401: number
  missingModel: boolean
  chunkDelayMs: number
  selectorPrimary?: string
  selectorOptional?: string | null
  optionalDecline: boolean
  handoffWorkspaceId?: string
  handoffSecondWorkspaceId?: string
  handoffNewName?: string
  nextId: number
  calls: FakeCall[]
}

const state: ProviderState = {
  delayMs: 0,
  hold: false,
  failNext401: 0,
  missingModel: false,
  chunkDelayMs: 0,
  optionalDecline: false,
  nextId: 1,
  calls: [],
}
const holdWaiters = new Set<() => void>()

function releaseHold(): void {
  state.hold = false
  for (const finish of holdWaiters) finish()
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function toolNamesOf(body: unknown): string[] {
  if (
    typeof body !== 'object' ||
    body === null ||
    !('tools' in body) ||
    !Array.isArray(body.tools)
  ) {
    return []
  }
  const names: string[] = []
  for (const tool of body.tools) {
    if (typeof tool !== 'object' || tool === null) continue
    if ('name' in tool && typeof tool.name === 'string') names.push(tool.name)
    else if (
      'function' in tool &&
      typeof tool.function === 'object' &&
      tool.function !== null &&
      'name' in tool.function &&
      typeof tool.function.name === 'string'
    ) {
      names.push(tool.function.name)
    }
  }
  return names
}

function curatedEmissionFor(
  toolNames: string[],
  lastUserText: string,
): { name: string; args: Record<string, unknown> } | undefined {
  if (!toolNames.includes('memory_write') || !lastUserText.includes('Job: remember,')) {
    return undefined
  }
  const match = /Candidate:\s*("(?:\\.|[^"\\])*")/s.exec(lastUserText)
  if (match?.[1] === undefined) return undefined
  let candidate: unknown
  try {
    candidate = JSON.parse(match[1])
  } catch {
    return undefined
  }
  if (typeof candidate !== 'string') return undefined
  const kindMatch = /^\[(fact|instruction|event|task)\]\s*/.exec(candidate)
  const kind = kindMatch?.[1] ?? 'fact'
  const content = (kindMatch === null ? candidate : candidate.slice(kindMatch[0].length))
    .trim()
    .slice(0, 2_000)
  if (content === '') return undefined
  captureSharedRecord(toolNames, lastUserText, kind, content)
  return { name: 'memory_write', args: { kind, content, importance: 0.5 } }
}

interface ListedRecord {
  id: string
  revision: number
  kind: string
  importance: number
  content: string
}

function parseListedRecords(text: string): ListedRecord[] {
  const linePattern =
    /^- id=([0-9a-f-]{36,64}) revision=(\d+) kind=(fact|instruction|event|task) importance=([0-9.]+)[^\n]*: ([^\n]*)$/gm
  const records: ListedRecord[] = []
  for (let found: RegExpExecArray | null; (found = linePattern.exec(text)) !== null;) {
    if (
      found[1] === undefined ||
      found[2] === undefined ||
      found[3] === undefined ||
      found[4] === undefined ||
      found[5] === undefined
    )
      continue
    records.push({
      id: found[1],
      revision: Number(found[2]),
      kind: found[3],
      importance: Number(found[4]),
      content: found[5],
    })
  }
  return records
}

function stringsContaining(value: unknown, needle: string, depth = 0): string[] {
  if (depth > 12) return []
  if (typeof value === 'string') return value.includes(needle) ? [value] : []
  if (Array.isArray(value)) {
    return value.flatMap((item) => stringsContaining(item, needle, depth + 1))
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).flatMap((item) => stringsContaining(item, needle, depth + 1))
  }
  return []
}

function allDecodedStrings(value: unknown, depth = 0): string[] {
  if (depth > 12) return []
  if (typeof value === 'string') {
    const out = [value]
    const trimmed = value.trim()
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        out.push(...allDecodedStrings(JSON.parse(value), depth + 1))
      } catch {}
    }
    return out
  }
  if (Array.isArray(value)) return value.flatMap((item) => allDecodedStrings(item, depth + 1))
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).flatMap((item) => allDecodedStrings(item, depth + 1))
  }
  return []
}

function reservationIdOf(body: unknown, message: string): string | undefined {
  const prefix = '[e2e:schedule60] '
  if (!message.startsWith(prefix)) return undefined
  const instruction = message.slice(prefix.length)
  for (const text of allDecodedStrings(body).reverse()) {
    if (!text.includes(instruction) || !text.startsWith('{')) continue
    try {
      const task: unknown = JSON.parse(text)
      if (
        task &&
        typeof task === 'object' &&
        'instruction' in task &&
        task.instruction === instruction &&
        'rule' in task &&
        'id' in task &&
        typeof task.id === 'string'
      )
        return task.id
    } catch {}
  }
  return undefined
}

function listedRecordsFrom(parsed: unknown, raw: string): ListedRecord[] {
  let records: ListedRecord[] = []
  for (const text of stringsContaining(parsed, '- id=')) {
    records.push(...parseListedRecords(text))
    if (records.length > 0) break
    try {
      const inner: unknown = JSON.parse(text)
      for (const innerText of stringsContaining(inner, '- id=')) {
        records.push(...parseListedRecords(innerText))
        if (records.length > 0) break
      }
    } catch {}
    if (records.length > 0) break
  }
  if (records.length === 0) {
    const rawPattern =
      /- id=([0-9a-f-]{36,64}) revision=(\d+) kind=(fact|instruction|event|task) importance=([0-9.]+)[^\\]*?: ((?:[^\\]|\\.)*?)(?=\\n- id=|\\n"|\\n\)|$)/g
    for (let found: RegExpExecArray | null; (found = rawPattern.exec(raw)) !== null;) {
      if (
        found[1] === undefined ||
        found[2] === undefined ||
        found[3] === undefined ||
        found[4] === undefined ||
        found[5] === undefined
      )
        continue
      let content = found[5]
      try {
        const decoded: unknown = JSON.parse('"' + content + '"')
        if (typeof decoded === 'string') content = decoded
      } catch {}
      records.push({
        id: found[1],
        revision: Number(found[2]),
        kind: found[3],
        importance: Number(found[4]),
        content,
      })
    }
  }
  const seenIds = new Set<string>()
  return records.filter((record) => {
    if (seenIds.has(record.id)) return false
    seenIds.add(record.id)
    return true
  })
}

function functionCallNamesAfterLastUser(parsed: unknown): string[] {
  const items =
    typeof parsed === 'object' &&
    parsed !== null &&
    'input' in parsed &&
    Array.isArray(parsed.input)
      ? parsed.input
      : typeof parsed === 'object' &&
          parsed !== null &&
          'messages' in parsed &&
          Array.isArray(parsed.messages)
        ? parsed.messages
        : []
  let lastUser = -1
  items.forEach((item: unknown, index: number) => {
    if (typeof item === 'object' && item !== null && 'role' in item && item.role === 'user') {
      lastUser = index
    }
  })
  const names: string[] = []
  items.forEach((item: unknown, index: number) => {
    if (index <= lastUser || typeof item !== 'object' || item === null) return
    if (
      'type' in item &&
      item.type === 'function_call' &&
      'name' in item &&
      typeof item.name === 'string'
    ) {
      names.push(item.name)
    }
    if ('tool_calls' in item && Array.isArray(item.tool_calls)) {
      for (const call of item.tool_calls) {
        if (
          typeof call === 'object' &&
          call !== null &&
          'function' in call &&
          typeof call.function === 'object' &&
          call.function !== null &&
          'name' in call.function &&
          typeof call.function.name === 'string'
        ) {
          names.push(call.function.name)
        }
      }
    }
  })
  return names
}

function extractionEmissionFor(
  toolNames: string[],
  lastUserText: string,
  parsed: unknown,
  step = 0,
): { name: string; args: Record<string, unknown> } | undefined {
  if (!toolNames.includes('read_entries') || !lastUserText.includes('Job: extract,')) {
    return undefined
  }
  const calls = functionCallNamesAfterLastUser(parsed)
  const joined = allDecodedStrings(parsed).join('\n')
  const markers = [...joined.matchAll(/\((?:end of entries, through|more after) #(\d+)\)/g)]
  const lastMarker = markers.at(-1)
  if (calls.includes('finish_extraction')) return undefined
  if (step === 0 && !calls.includes('read_entries')) return { name: 'read_entries', args: {} }
  if (calls.includes('memory_write') || calls.includes('memory_decline') || step >= 3) {
    return {
      name: 'finish_extraction',
      args: { lastEntryId: lastMarker?.[1] === undefined ? 0 : Number(lastMarker[1]) },
    }
  }
  if (lastMarker?.[0].startsWith('(more after')) {
    return { name: 'read_entries', args: { after: Number(lastMarker[1]) } }
  }
  const afterEntry = Number(/entries after (\d+)\./.exec(lastUserText)?.[1] ?? 0)
  const entries = [...joined.matchAll(/^#(\d+) ([a-z]+): (.*)$/gm)].map((match) => ({
    id: Number(match[1]),
    text: match[3] ?? '',
  }))
  const cited = entries.filter(
    (entry) => /(?:EXTRACT\d+TOKEN|企業向け専用製品)/.test(entry.text) && entry.id > afterEntry,
  )
  const first = cited[0]
  if (first === undefined) {
    if (calls.includes('memory_decline') || step >= 2) {
      return {
        name: 'finish_extraction',
        args: { lastEntryId: lastMarker?.[1] === undefined ? 0 : Number(lastMarker[1]) },
      }
    }
    return { name: 'memory_decline', args: { reason: 'Nothing lasting' } }
  }
  const workspaceId = /from workspace ([0-9a-f-]{36})/.exec(lastUserText)?.[1]
  return {
    name: 'memory_write',
    args: {
      kind: 'fact',
      content: first.text
        .replace(/^\[[^\]]*\]\s*/u, '')
        .trim()
        .slice(0, 2_000),
      importance: 0.5,
      sourceEntryFrom: first.id,
      sourceEntryTo: first.id,
      ...(workspaceId === undefined ? {} : { scope: `workspace:${workspaceId}` }),
    },
  }
}

const sharedCaptures = new Map<string, Array<{ agentId: string; id: string; content: string }>>()

function captureSharedRecord(
  _toolNames: string[],
  lastUserText: string,
  kind: string,
  content: string,
): void {
  const token = /SHARED\d+TOKEN/.exec(content)?.[0]
  if (token === undefined) return
  const parsedPrompt = /Job: remember, from agent ([0-9a-f-]{36}), entries (\d+)-(\d+)\./.exec(
    lastUserText,
  )
  const agentId = parsedPrompt?.[1]
  const from = parsedPrompt?.[2]
  if (agentId === undefined || from === undefined) return
  const id = createHash('sha256')
    .update(JSON.stringify([`agent:${agentId}`, kind, content, agentId, Number(from)]))
    .digest('hex')
  const entries = sharedCaptures.get(token) ?? []
  if (!entries.some((entry) => entry.id === id)) entries.push({ agentId, id, content })
  sharedCaptures.set(token, entries)
}

function sharedEmissionFor(
  step: number,
  toolNames: string[],
  lastUserText: string,
  parsed: unknown,
  raw: string,
): { name: string; args: Record<string, unknown> } | undefined {
  if (
    !toolNames.includes('shared_write') ||
    !lastUserText.includes('Job: consolidate scope agent:')
  ) {
    return undefined
  }
  const scopeUuid = /consolidate scope agent:([0-9a-f-]{36})/.exec(lastUserText)?.[1]
  if (scopeUuid === undefined) return undefined
  let chosen:
    | { token: string; kodamaEntry: { agentId: string; id: string; content: string } }
    | undefined
  for (const [token, entries] of sharedCaptures) {
    const kodamaEntry = entries.find((entry) => entry.content.includes(' kodama fact'))
    if (kodamaEntry !== undefined && kodamaEntry.agentId === scopeUuid) {
      chosen = { token, kodamaEntry }
      break
    }
  }
  if (chosen === undefined) return undefined
  if (step === 0) return { name: 'list_records', args: {} }
  if (step !== 1) return undefined
  const listing = listedRecordsFrom(parsed, raw)
  const kodamaList = listing.find(
    (record) => record.id === chosen.kodamaEntry.id && record.content.includes(chosen.token),
  )
  const probeEntry = (sharedCaptures.get(chosen.token) ?? []).find(
    (entry) => entry.agentId !== scopeUuid,
  )
  if (kodamaList === undefined || probeEntry === undefined) return undefined
  return {
    name: 'shared_write',
    args: {
      space: 'global',
      kind: 'fact',
      content: `${chosen.token} shared fact`,
      importance: 0.5,
      sourceIds: [kodamaList.id, probeEntry.id],
    },
  }
}

function consolidatedEmissionFor(
  step: number,
  toolNames: string[],
  lastUserText: string,
  parsed: unknown,
  raw: string,
): { name: string; args: Record<string, unknown> } | undefined {
  if (
    !toolNames.includes('list_records') ||
    !lastUserText.includes('Job: consolidate scope agent:')
  ) {
    return undefined
  }
  if (step === 0) return { name: 'list_records', args: {} }
  if (step !== 1) return undefined
  const records = listedRecordsFrom(parsed, raw)
  const byToken = new Map<string, typeof records>()
  for (const record of records) {
    const token = /CONSOL\d+TOKEN/.exec(record.content)?.[0]
    if (token === undefined) continue
    byToken.set(token, [...(byToken.get(token) ?? []), record])
  }
  for (const group of byToken.values()) {
    const base = group.find((r) => !r.content.endsWith(' duplicate')) ?? group[0]
    const dup =
      group.find((r) => r !== base && r.content.endsWith(' duplicate')) ??
      group.find((r) => r !== base)
    if (base !== undefined && dup !== undefined) {
      return {
        name: 'memory_supersede',
        args: {
          oldId: dup.id,
          oldRevision: dup.revision,
          kind: base.kind,
          content: base.content + ' merged',
          importance: base.importance,
        },
      }
    }
  }
  return { name: 'memory_decline', args: { reason: 'Nothing to merge' } }
}

function userTextsOf(body: unknown): string[] {
  if (typeof body !== 'object' || body === null) return []
  const items =
    'input' in body && Array.isArray(body.input)
      ? body.input
      : 'messages' in body && Array.isArray(body.messages)
        ? body.messages
        : []
  const texts: string[] = []
  for (const item of items) {
    if (typeof item !== 'object' || item === null || !('role' in item) || item.role !== 'user') {
      continue
    }
    const content = 'content' in item ? item.content : undefined
    if (typeof content === 'string') texts.push(content)
    else if (Array.isArray(content)) {
      texts.push(
        content
          .map((part: unknown) =>
            typeof part === 'object' &&
            part !== null &&
            'text' in part &&
            typeof part.text === 'string'
              ? part.text
              : '',
          )
          .join(''),
      )
    }
  }
  return texts
}

function waitDelay(req: IncomingMessage, res: ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    if (state.delayMs <= 0) {
      resolve()
      return
    }
    const timer = setTimeout(resolve, state.delayMs)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    res.on('close', done)
    req.on('close', done)
  })
}

function waitHold(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!state.hold) return Promise.resolve()
  return new Promise((resolve) => {
    let finished = false
    const done = () => {
      if (finished) return
      finished = true
      holdWaiters.delete(done)
      res.off('close', done)
      req.off('close', done)
      resolve()
    }
    holdWaiters.add(done)
    res.on('close', done)
    req.on('close', done)
  })
}

function samplePdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 4 /Kids [3 0 R 4 0 R 5 0 R 6 0 R] >>',
  ]
  const paint = '0 0.5 0.4 rg 0 0 300 400 re f BT /F1 20 Tf 1 1 1 rg 30 300 Td (Report) Tj ET'
  for (let i = 0; i < 4; i++)
    objects.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 8 0 R >> >> /Contents 7 0 R >>',
    )
  objects.push(`<< /Length ${paint.length} >>\nstream\n${paint}\nendstream`)
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  let pdf = '%PDF-1.4\n'
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const [index, object] of objects.entries()) {
    xref += `${String(pdf.length).padStart(10, '0')} 00000 n \n`
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  return `${pdf}${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF`
}

function workEmissionFor(
  toolNames: string[],
  text: string,
): { name: string; args: Record<string, unknown> } | undefined {
  if (!text.includes('Work: ')) return undefined
  if (text.includes('検索精度に絞る') && toolNames.includes('send_outbox')) {
    return {
      name: 'send_outbox',
      args: {
        summary: 'どちらの方針で進めますか？',
        choices: [
          { label: '方針A', detail: '短く要点だけ報告する' },
          { label: '方針B', detail: '根拠と手順も含めて報告する' },
        ],
      },
    }
  }
  if (text.includes('成果物を残す') && toolNames.includes('create_artifact')) {
    return {
      name: 'create_artifact',
      args: { filename: 'work-report.txt', content: '作業の成果物' },
    }
  }
  if (text.includes('Selected workspace files') && toolNames.includes('read_artifact')) {
    const match = text.match(/"artifactId":"([^"]+)"/)
    if (match?.[1] !== undefined) {
      return { name: 'read_artifact', args: { artifactId: match[1] } }
    }
  }
  return undefined
}

function workReplyFor(
  lastUserText: string,
  userTexts: readonly string[],
  decodedText: string,
): string | undefined {
  const isWork =
    lastUserText.includes('Work: ') || userTexts.some((text) => text.includes('Work: '))
  if (!isWork) return undefined
  if (lastUserText.includes('Operator answered'))
    return '検索精度は上位5件の再現率、長文要約は根拠を示せた文の割合で比較します。'
  if (lastUserText.includes('Operator approved deferred tool call'))
    return '承認を受け取り、作業を完了しました。'
  if (decodedText.includes('再現率') && decodedText.includes('評価データ100件'))
    return '添付ファイルの検索精度の比較を確認しました。'
  return '検索精度は上位5件の再現率、長文要約は根拠を示せた文の割合で比較します。'
}

function naturalHandoffEmission(
  toolNames: string[],
  text: string,
  step: number,
): { name: string; args: Record<string, unknown> } | undefined {
  if (step !== 0 || !toolNames.includes('propose_handoff')) return undefined
  if (
    (text.includes('前回の論文比較の続きはどこで話せる？') || text.includes('再現手順も加えて')) &&
    state.handoffWorkspaceId !== undefined
  ) {
    return {
      name: 'propose_handoff',
      args: {
        action: 'send',
        requestText: text.includes('再現手順も加えて')
          ? '前回の比較の続きとして、評価指標・計算条件・再現手順を確認してください。'
          : '前回の比較の続きとして、評価指標と計算条件を確認してください。',
        summary: '比較の前提・評価指標・計算条件の確認',
        workspaceIds: state.handoffWorkspaceId,
        selectedWorkspaceId: state.handoffWorkspaceId,
      },
    }
  }
  if (
    text.includes('候補の部屋に比較依頼を送って') &&
    state.handoffWorkspaceId !== undefined &&
    state.handoffSecondWorkspaceId !== undefined
  ) {
    return {
      name: 'propose_handoff',
      args: {
        action: 'send',
        requestText: '比較対象の論文について、評価指標と計算条件を確認してください。',
        workspaceIds: `${state.handoffWorkspaceId},${state.handoffSecondWorkspaceId}`,
        selectedWorkspaceId: state.handoffWorkspaceId,
      },
    }
  }
  if (
    text.includes('比較できる部屋をいくつか見せて') &&
    state.handoffWorkspaceId !== undefined &&
    state.handoffSecondWorkspaceId !== undefined
  ) {
    return {
      name: 'propose_handoff',
      args: {
        action: 'open',
        requestText: '比較の続きを進める',
        workspaceIds: `${state.handoffWorkspaceId},${state.handoffSecondWorkspaceId}`,
      },
    }
  }
  if (text.includes('この比較の続きを新しい部屋で進めたい') && state.handoffNewName !== undefined) {
    return {
      name: 'propose_handoff',
      args: {
        action: 'open',
        requestText: '次の比較を進める',
        newWorkspaceName: state.handoffNewName,
        newWorkspaceInstructions: '評価指標の比較を続ける',
      },
    }
  }
  return undefined
}

function naturalHandoffReply(text: string): string | undefined {
  if (text.includes('候補の部屋に比較依頼を送って')) return '投稿先と依頼内容を確認してください。'
  if (text.includes('前回の論文比較の続きはどこで話せる？'))
    return '前回の比較は「論文の比較」で続けられます。依頼文を変えたい場合は、ここで教えてください。'
  if (text.includes('再現手順も加えて')) return '再現手順の確認も依頼に加えました。'
  if (text.includes('比較できる部屋をいくつか見せて'))
    return '比較を続けられる部屋が複数あります。目的とメンバーを見比べて、続ける部屋を選んでください。'
  if (text.includes('この比較の続きを新しい部屋で進めたい'))
    return '新しい部屋を提案しました。名前や目的、担当を確認してから作成してください。'
  return undefined
}

function toolEmissionFor(
  text: string,
): { name: string; args: Record<string, unknown> } | undefined {
  const after = (prefix: string): string | undefined => {
    const at = text.indexOf(prefix)
    return at < 0 ? undefined : text.slice(at + prefix.length).trim()
  }
  if (text.includes('[e2e:files]'))
    return {
      name: 'execute_code',
      args: {
        files: [],
        code: `export default (input) => ({ result: 'ready', files: input.map(([filename, mediaType, text]) => ({ filename, mediaType, bytes: new TextEncoder().encode(text) })) })`,
        input: [
          ['report.pdf', 'application/pdf', samplePdf()],
          ['data.csv', 'text/csv', 'item,total\n"A,B",42'],
          [
            'chart.svg',
            'image/svg+xml',
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 60"><image href="https://example.org/tracker"/><rect width="80" height="60" fill="teal"/></svg>',
          ],
          ['raw.bin', 'application/octet-stream', 'raw'],
        ],
      },
    }
  const html = after('[e2e:html]')
  if (html !== undefined)
    return {
      name: 'create_artifact',
      args: { filename: 'report.html', mediaType: 'text/html', content: html },
    }
  const markdown = after('[e2e:markdown]')
  if (markdown !== undefined)
    return {
      name: 'create_artifact',
      args: { filename: 'report.md', mediaType: 'text/markdown', content: markdown },
    }
  const handoffPropose = after('[e2e:handoff-propose]')
  if (handoffPropose !== undefined) {
    try {
      const parsed: unknown = JSON.parse(handoffPropose)
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        const args: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(parsed)) args[key] = value
        return { name: 'propose_handoff', args }
      }
    } catch {}
  }
  const createRest = after('[e2e:create]')
  if (createRest !== undefined) {
    const [displayName = 'Probe Agent', ...promptParts] = createRest
      .split('|')
      .map((part) => part.trim())
    const args: Record<string, unknown> = { displayName: displayName || 'Probe Agent' }
    const systemPrompt = promptParts.join(' | ').trim()
    if (systemPrompt !== '') args.systemPrompt = systemPrompt
    return { name: 'create_agent', args }
  }
  const schedule60Rest = after('[e2e:schedule60]')
  if (schedule60Rest !== undefined) {
    return {
      name: 'schedule_task',
      args: {
        instruction: schedule60Rest || 'probe schedule',
        schedule: { kind: 'once', delay_seconds: 60 },
      },
    }
  }
  const cronRest = after('[e2e:schedule-cron]')
  if (cronRest !== undefined)
    return {
      name: 'schedule_task',
      args: {
        instruction: cronRest,
        schedule: { kind: 'cron', expression: '0 3 1 1 *', timezone: 'UTC' },
      },
    }
  const fileRest = after('[e2e:file]')
  if (fileRest !== undefined) {
    const [content = ''] = fileRest.split('\n')
    return { name: 'create_artifact', args: { filename: '集計 結果.csv', content } }
  }
  const readRest = after('[e2e:read-file]')
  if (readRest !== undefined) {
    return { name: 'read_artifact', args: { artifactId: readRest.trim() } }
  }
  const reportRest = after('[e2e:report-file]')
  if (reportRest !== undefined) {
    return {
      name: 'send_outbox',
      args: {
        summary: '集計が終わりました',
        artifactIds: [reportRest.trim()],
        urgency: 'immediate',
      },
    }
  }
  const cancelScheduleRest = after('[e2e:cancel-schedule]')
  if (cancelScheduleRest !== undefined) {
    return { name: 'cancel_scheduled_task', args: { task_id: cancelScheduleRest.trim() } }
  }
  const scheduleRest = after('[e2e:schedule]')
  if (scheduleRest !== undefined) {
    return {
      name: 'schedule_task',
      args: {
        instruction: scheduleRest || 'probe schedule',
        schedule: { kind: 'once', delay_seconds: 3600 },
      },
    }
  }
  const completed = after('[e2e:complete-task]')
  const taskRest = completed ?? after('[e2e:task]')
  if (taskRest !== undefined) {
    const body = taskRest || 'probe task'
    const [title, summary] = body.split('\n')
    return {
      name: 'task_write',
      args: {
        slug: 'probe-task',
        title: title?.slice(0, 128) || 'Probe task',
        status: completed === undefined ? 'in_progress' : 'completed',
        summary: (summary || body).slice(0, 280),
        body,
      },
    }
  }
  const rememberRest = after('[e2e:remember]')
  if (rememberRest !== undefined) {
    return { name: 'remember', args: { content: (rememberRest || 'probe memory').slice(0, 2_000) } }
  }
  const rememberAt = text.lastIndexOf('覚えて')
  if (rememberAt >= 0) {
    const rest = text
      .slice(rememberAt + 3)
      .replace(/^[\s:：]+/u, '')
      .trim()
    if (rest.length > 0) {
      return { name: 'remember', args: { content: rest.slice(0, 2_000) } }
    }
  }
  const contactRest = after('[e2e:contact]')
  if (contactRest !== undefined) {
    const [target = '', ...messageParts] = contactRest.split('|')
    return {
      name: 'contact_agent',
      args: { target: target.trim(), message: messageParts.join('|').trim() || 'probe' },
    }
  }
  const discover = after('[e2e:discover]')
  if (discover !== undefined) return { name: 'discover_agents', args: { query: discover.trim() } }
  const url = after('[e2e:fetch]')
  if (url !== undefined) return { name: 'web_fetch', args: { url: url.trim() } }
  if (text.includes('[e2e:tool]')) return { name: 'current_time', args: {} }
  return undefined
}

function waitChunk(req: IncomingMessage, res: ServerResponse, ms: number): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0) {
      resolve()
      return
    }
    const timer = setTimeout(resolve, ms)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    res.on('close', done)
    req.on('close', done)
  })
}

async function sseStreamChunked(
  req: IncomingMessage,
  res: ServerResponse,
  call: number,
  token: string,
): Promise<void> {
  const thinkingFull = '考え中 ' + token
  const splitAt = Math.ceil(thinkingFull.length / 2)
  const reasoningItem = {
    type: 'reasoning',
    id: `rs_fake_${call}`,
    summary: [{ type: 'summary_text', text: thinkingFull }],
  }
  const messageItem = {
    type: 'message',
    id: `msg_fake_${call}`,
    role: 'assistant',
    status: 'completed',
    content: [
      {
        type: 'output_text',
        text: `fake-stream[${token}] chunk-one chunk-two`,
        annotations: [],
      },
    ],
  }
  const events: Array<[string, unknown]> = [
    [
      'response.created',
      { type: 'response.created', response: { id: `resp_fake_${call}`, status: 'in_progress' } },
    ],
    [
      'response.output_item.added',
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { type: 'reasoning', id: reasoningItem.id, summary: [] },
      },
    ],
    [
      'response.reasoning_summary_text.delta',
      {
        type: 'response.reasoning_summary_text.delta',
        output_index: 0,
        item_id: reasoningItem.id,
        delta: thinkingFull.slice(0, splitAt),
      },
    ],
  ]
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const write = (event: string, data: unknown) =>
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  for (const [event, data] of events) {
    if (res.destroyed) return
    write(event, data)
  }
  await waitChunk(req, res, state.chunkDelayMs)
  if (res.destroyed) return
  write('response.reasoning_summary_text.delta', {
    type: 'response.reasoning_summary_text.delta',
    output_index: 0,
    item_id: reasoningItem.id,
    delta: thinkingFull.slice(splitAt),
  })
  if (res.destroyed) return
  write('response.output_item.done', {
    type: 'response.output_item.done',
    output_index: 0,
    item: reasoningItem,
  })
  if (res.destroyed) return
  write('response.output_item.added', {
    type: 'response.output_item.added',
    output_index: 1,
    item: { ...messageItem, content: [], status: 'in_progress' },
  })
  if (res.destroyed) return
  write('response.output_text.delta', {
    type: 'response.output_text.delta',
    output_index: 1,
    content_index: 0,
    item_id: messageItem.id,
    delta: `fake-stream[${token}] chunk-one`,
  })
  await waitChunk(req, res, state.chunkDelayMs)
  if (res.destroyed) return
  write('response.output_text.delta', {
    type: 'response.output_text.delta',
    output_index: 1,
    content_index: 0,
    item_id: messageItem.id,
    delta: ' chunk-two',
  })
  if (res.destroyed) return
  write('response.output_item.done', {
    type: 'response.output_item.done',
    output_index: 1,
    item: messageItem,
  })
  if (res.destroyed) return
  write('response.completed', {
    type: 'response.completed',
    response: {
      id: `resp_fake_${call}`,
      status: 'completed',
      output: [reasoningItem, messageItem],
      usage: { input_tokens: 5, output_tokens: 4, total_tokens: 9 },
    },
  })
  res.end()
}

function sseToolCall(res: ServerResponse, call: number, name: string, args: unknown): void {
  const argumentsJson = JSON.stringify(args)
  const item = {
    type: 'function_call',
    id: `fc_fake_${call}`,
    call_id: `call_fake_${call}`,
    name,
    arguments: argumentsJson,
    status: 'completed',
  }
  const events: Array<[string, unknown]> = [
    [
      'response.created',
      { type: 'response.created', response: { id: `resp_fake_${call}`, status: 'in_progress' } },
    ],
    [
      'response.output_item.added',
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { ...item, arguments: '', status: 'in_progress' },
      },
    ],
    [
      'response.function_call_arguments.delta',
      {
        type: 'response.function_call_arguments.delta',
        output_index: 0,
        item_id: item.id,
        delta: argumentsJson,
      },
    ],
    ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item }],
    [
      'response.completed',
      {
        type: 'response.completed',
        response: {
          id: `resp_fake_${call}`,
          status: 'completed',
          output: [item],
          usage: { input_tokens: 5, output_tokens: 4, total_tokens: 9 },
        },
      },
    ],
  ]
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  for (const [event, data] of events)
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  res.end()
}

function sse(res: ServerResponse, text: string, call: number): void {
  const inputTokens = text.includes('[e2e:full-context]') ? 10_000_000 : 5
  const item = {
    type: 'message',
    id: `msg_fake_${call}`,
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  }
  const events: Array<[string, unknown]> = [
    [
      'response.created',
      { type: 'response.created', response: { id: `resp_fake_${call}`, status: 'in_progress' } },
    ],
    [
      'response.output_item.added',
      { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
    ],
    [
      'response.output_text.delta',
      {
        type: 'response.output_text.delta',
        output_index: 0,
        content_index: 0,
        item_id: item.id,
        delta: text,
      },
    ],
    ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item }],
    [
      'response.completed',
      {
        type: 'response.completed',
        response: {
          id: `resp_fake_${call}`,
          status: 'completed',
          output: [item],
          usage: { input_tokens: inputTokens, output_tokens: 4, total_tokens: inputTokens + 4 },
        },
      },
    ],
  ]
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  for (const [event, data] of events)
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  res.end()
}

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (req.method === 'POST' && url.pathname === '/__control') {
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) body += chunk
    const control: unknown = JSON.parse(body || '{}')
    if (typeof control !== 'object' || control === null) {
      sendJson(res, 400, { error: 'control must be an object' })
      return
    }
    if ('reset' in control && control.reset === true) {
      state.delayMs = 0
      releaseHold()
      state.failNext401 = 0
      state.missingModel = false
      state.chunkDelayMs = 0
      state.selectorPrimary = undefined
      state.selectorOptional = undefined
      state.optionalDecline = false
      state.handoffWorkspaceId = undefined
      state.handoffSecondWorkspaceId = undefined
      state.handoffNewName = undefined
      state.calls.length = 0
      sharedCaptures.clear()
    }
    if ('delayMs' in control && typeof control.delayMs === 'number') {
      state.delayMs = control.delayMs
    }
    if ('hold' in control && typeof control.hold === 'boolean') {
      if (control.hold) state.hold = true
      else releaseHold()
    }
    if ('failNext401' in control && typeof control.failNext401 === 'number') {
      state.failNext401 = control.failNext401
    }
    if ('missingModel' in control && typeof control.missingModel === 'boolean') {
      state.missingModel = control.missingModel
    }
    if ('chunkDelayMs' in control && typeof control.chunkDelayMs === 'number') {
      state.chunkDelayMs = Math.min(30_000, Math.max(0, control.chunkDelayMs))
    }
    if ('selectorPrimary' in control) {
      state.selectorPrimary =
        typeof control.selectorPrimary === 'string' ? control.selectorPrimary : undefined
    }
    if ('selectorOptional' in control) {
      state.selectorOptional =
        typeof control.selectorOptional === 'string' ? control.selectorOptional : null
    }
    if ('optionalDecline' in control && typeof control.optionalDecline === 'boolean') {
      state.optionalDecline = control.optionalDecline
    }
    if ('handoffWorkspaceId' in control) {
      state.handoffWorkspaceId =
        typeof control.handoffWorkspaceId === 'string' ? control.handoffWorkspaceId : undefined
    }
    if ('handoffSecondWorkspaceId' in control) {
      state.handoffSecondWorkspaceId =
        typeof control.handoffSecondWorkspaceId === 'string'
          ? control.handoffSecondWorkspaceId
          : undefined
    }
    if ('handoffNewName' in control) {
      state.handoffNewName =
        typeof control.handoffNewName === 'string' ? control.handoffNewName : undefined
    }
    sendJson(res, 200, {
      delayMs: state.delayMs,
      hold: state.hold,
      failNext401: state.failNext401,
      chunkDelayMs: state.chunkDelayMs,
      selectorPrimary: state.selectorPrimary ?? null,
      selectorOptional: state.selectorOptional === undefined ? 'auto' : state.selectorOptional,
      optionalDecline: state.optionalDecline,
      calls: state.calls.length,
    })
    return
  }
  if (req.method === 'GET' && url.pathname === '/__state') {
    sendJson(res, 200, {
      delayMs: state.delayMs,
      hold: state.hold,
      failNext401: state.failNext401,
      chunkDelayMs: state.chunkDelayMs,
      selectorPrimary: state.selectorPrimary ?? null,
      selectorOptional: state.selectorOptional === undefined ? 'auto' : state.selectorOptional,
      optionalDecline: state.optionalDecline,
      calls: state.calls,
    })
    return
  }
  if (req.method === 'POST' && url.pathname === '/v1/responses') {
    let raw = ''
    req.setEncoding('utf8')
    for await (const chunk of req) raw += chunk
    let parsed: unknown
    try {
      parsed = JSON.parse(raw || '{}')
    } catch {
      parsed = null
    }
    const step = (() => {
      const body: unknown = parsed
      const items =
        typeof body === 'object' && body !== null && 'input' in body && Array.isArray(body.input)
          ? body.input
          : typeof body === 'object' &&
              body !== null &&
              'messages' in body &&
              Array.isArray(body.messages)
            ? body.messages
            : []
      let lastUser = -1
      items.forEach((item: unknown, index: number) => {
        if (typeof item === 'object' && item !== null && 'role' in item && item.role === 'user') {
          lastUser = index
        }
      })
      if (lastUser < 0) return (raw.match(/"function_call_output"/g) ?? []).length
      return items.filter((item: unknown, index: number) => {
        if (index <= lastUser || typeof item !== 'object' || item === null) return false
        const type = 'type' in item ? item.type : undefined
        const role = 'role' in item ? item.role : undefined
        return type === 'function_call_output' || role === 'tool'
      }).length
    })()
    const userTexts = userTextsOf(parsed)
    const toolNames = toolNamesOf(parsed)
    const record: FakeCall = {
      id: state.nextId,
      lastUserText: userTexts.at(-1) ?? '',
      userTexts,
      toolNames,
      step,
      kind: '',
      status: 'started',
      aborted: false,
      startedAt: Date.now(),
      endedAt: null,
    }
    if (step > 0) {
      const taskId = reservationIdOf(parsed, record.lastUserText)
      if (taskId) record.scheduledTaskId = taskId
    }
    state.nextId += 1
    state.calls.push(record)
    let finished = false
    res.on('close', () => {
      if (!finished) {
        record.aborted = true
        record.status = 'aborted'
        record.endedAt = Date.now()
      }
    })
    const fail = state.failNext401 > 0
    if (fail) state.failNext401 -= 1
    const decodedBeforeHold = allDecodedStrings(parsed).join('\n')
    if (
      decodedBeforeHold.includes('You are a routing selector for a group Workspace conversation.')
    ) {
      record.kind = 'selector'
    }
    await waitDelay(req, res)
    await waitHold(req, res)
    if (res.destroyed || record.aborted) return
    finished = true
    record.endedAt = Date.now()
    if (fail) {
      record.status = 'failed401'
      record.kind = 'failed401'
      sendJson(res, 401, {
        error: {
          message: 'Incorrect API key provided: sk-fake-e2e. (fake provider)',
          type: 'invalid_request_error',
          code: 'invalid_api_key',
        },
      })
      return
    }
    if (state.missingModel) {
      record.status = 'failed404'
      sendJson(res, 404, {
        error: {
          message: 'The model does not exist or you do not have access to it. (fake provider)',
          type: 'invalid_request_error',
          code: 'model_not_found',
        },
      })
      return
    }
    record.status = 'completed'
    if (record.lastUserText.startsWith('<conversation>')) {
      record.kind = 'text'
      sse(res, `fake-summary#${record.id}`, record.id)
      return
    }
    const decodedText = allDecodedStrings(parsed).join('\n')
    if (decodedText.includes('You are a routing selector for a group Workspace conversation.')) {
      record.kind = 'selector'
      let candidates: Array<{ agentId: string; displayName: string; participation?: string }> = []
      try {
        const payload: unknown = JSON.parse(record.lastUserText)
        if (
          typeof payload === 'object' &&
          payload !== null &&
          'candidates' in payload &&
          Array.isArray(payload.candidates)
        ) {
          candidates = payload.candidates.filter(
            (
              candidate,
            ): candidate is { agentId: string; displayName: string; participation?: string } =>
              typeof candidate === 'object' &&
              candidate !== null &&
              'agentId' in candidate &&
              typeof candidate.agentId === 'string' &&
              'displayName' in candidate &&
              typeof candidate.displayName === 'string',
          )
        }
      } catch {}
      const matchCandidate = (value: string | undefined) =>
        value === undefined
          ? undefined
          : candidates.find(
              (candidate) =>
                candidate.agentId === value ||
                candidate.displayName.toLowerCase() === value.toLowerCase(),
            )
      const primary =
        matchCandidate(state.selectorPrimary) ??
        candidates.find((candidate) => candidate.participation === 'proactive') ??
        candidates[0]
      const optional =
        state.selectorOptional === null
          ? undefined
          : (matchCandidate(state.selectorOptional ?? undefined) ??
            candidates.find(
              (candidate) =>
                candidate.agentId !== primary?.agentId && candidate.participation !== 'mentioned',
            ))
      if (primary === undefined) {
        sse(res, 'not json', record.id)
        return
      }
      sse(
        res,
        JSON.stringify({
          primaryAgentId: primary.agentId,
          optionalAgentId:
            optional === undefined || optional.agentId === primary.agentId
              ? null
              : optional.agentId,
        }),
        record.id,
      )
      return
    }
    let emission =
      step === 0
        ? (naturalHandoffEmission(toolNames, record.lastUserText, step) ??
          curatedEmissionFor(toolNames, record.lastUserText) ??
          extractionEmissionFor(toolNames, record.lastUserText, parsed, step) ??
          sharedEmissionFor(step, toolNames, record.lastUserText, parsed, raw) ??
          consolidatedEmissionFor(step, toolNames, record.lastUserText, parsed, raw) ??
          workEmissionFor(toolNames, record.lastUserText) ??
          toolEmissionFor(record.lastUserText))
        : (sharedEmissionFor(step, toolNames, record.lastUserText, parsed, raw) ??
          extractionEmissionFor(toolNames, record.lastUserText, parsed, step) ??
          consolidatedEmissionFor(step, toolNames, record.lastUserText, parsed, raw))
    if (
      emission === undefined &&
      step === 0 &&
      record.lastUserText.includes('Operator approved deferred tool call')
    ) {
      const match = /\{[^{}]*"displayName"[^{}]*\}/g
      let argsText: string | undefined
      for (let found: RegExpExecArray | null; (found = match.exec(record.lastUserText)) !== null;) {
        argsText = found[0]
      }
      if (argsText !== undefined) {
        try {
          const parsedArgs: unknown = JSON.parse(argsText)
          if (typeof parsedArgs === 'object' && parsedArgs !== null) {
            const args: Record<string, unknown> = {}
            for (const [key, value] of Object.entries(parsedArgs)) args[key] = value
            emission = { name: 'create_agent', args }
          }
        } catch {}
      }
    }
    if (step === 0 && record.lastUserText.includes('[e2e:stream]')) {
      record.kind = 'stream'
      const token =
        record.lastUserText
          .slice(record.lastUserText.indexOf('[e2e:stream]') + '[e2e:stream]'.length)
          .trim()
          .split(/\s+/)[0] ?? 'STREAM'
      await sseStreamChunked(req, res, record.id, token)
      return
    }
    if (emission !== undefined) {
      record.kind = 'tool'
      sseToolCall(res, record.id, emission.name, emission.args)
      return
    }
    if (step === 0) {
      const name = /Your current name is "([^"]+)"/.exec(decodedText)?.[1]
      const optional = decodedText.includes(
        'You are an optional contributor writing after another member answered.',
      )
      const ownerText =
        /^Operator message \(owner\):\n([\s\S]*)$/.exec(record.lastUserText)?.[1] ??
        record.userTexts
          .map((text) => /^Operator message \(owner\):\n([\s\S]*)$/.exec(text)?.[1])
          .findLast((text) => text !== undefined)
      const owner = ownerText?.trim()
      if (name !== undefined && optional) {
        record.kind = 'text'
        const reply = state.optionalDecline
          ? '[[no_add]]'
          : '補足担当です。別の観点では、再現手順と評価データの前提を揃えると比較しやすくなります。'
        sse(res, reply, record.id)
        return
      }
      if (name !== undefined && owner !== undefined && owner.length > 0) {
        record.kind = 'text'
        const excerpt = owner.replace(/\s+/g, ' ').slice(0, 80)
        const lower = name.toLowerCase()
        const exactReplies: Record<string, Record<string, string>> = {
          '3本の論文を比較して、それぞれの強みを教えてください。': {
            research:
              '調査担当です。3本の比較では、Aが精度、Bが再現性、Cが計算コストで優れています。まずAを基準に、Bで再現性を確認するのが妥当です。',
          },
          '評価指標の面で弱点はありますか？': {
            review:
              'レビュー担当です。弱点は評価指標の定義が論文ごとに違う点です。精度だけでなく、再現手順とデータ分割を揃えて比較してください。',
          },
          '再現性の確認方法も教えてください。': {
            research:
              '調査担当です。再現性は同じデータ分割で3回試行し、平均と分散を併記すると確認できます。',
            review:
              'レビュー担当です。再現性は同じデータ分割で3回試行し、手順と乱数種を揃えて確認するのが確実です。',
          },
          '論文の比較で最初に確認すべき点は？': {
            research:
              '調査担当です。まず評価データと前提条件を揃えると、論文ごとの差が見えやすくなります。',
          },
          '論文の比較の弱点を挙げてください。': {
            research:
              '調査担当です。弱点は、論文ごとにデータセットと評価指標が異なり、単純比較しにくい点です。',
            review:
              'レビュー担当です。比較の弱点は計算条件の差です。精度だけでなく再現手順と計算コストも並べて確認してください。',
          },
          '論文の比較の進め方を確認してください。': {
            research:
              '調査担当です。同じデータ分割で再現性を確認し、精度と計算コストを表にまとめる手順が良さそうです。',
            review:
              'レビュー担当です。進め方は、評価指標を定義してから各論文の前提を揃え、再現手順を確認する順番が妥当です。',
          },
          '論文比較の前提で揃えるべきものは？': {
            research:
              '調査担当です。論文比較の前提では、データ分割・前処理・計算環境の3点を揃える必要があります。',
          },
          '論文比較の弱点はどこにある？': {
            research:
              '調査担当です。論文比較の弱点は、データセットと評価指標の違いで単純比較できない点です。',
            review:
              'レビュー担当です。論文比較の弱点は計算条件の差です。精度だけでなく再現手順と計算コストも並べて確認してください。',
          },
          '論文比較の進め方を教えてください。': {
            research:
              '調査担当です。同じデータ分割で再現性を確認し、精度と計算コストを表にまとめる手順が良さそうです。',
            review:
              'レビュー担当です。評価指標を定義してから各論文の前提を揃え、再現手順を確認する順番が妥当です。',
          },
        }
        const role = lower.includes('review')
          ? 'review'
          : lower.includes('research')
            ? 'research'
            : lower
        const reply =
          exactReplies[owner]?.[role] ??
          (role === 'review'
            ? `レビュー担当です。${excerpt} について、前提と抜けを確認しました。次は評価指標を明文化しましょう。`
            : role === 'research'
              ? `調査担当です。${excerpt} について、根拠を確認して要点を整理しました。`
              : `${name}です。${excerpt} を確認しました。`)
        sse(res, reply, record.id)
        return
      }
    }
    if (record.lastUserText.includes('覚えて')) {
      record.kind = 'text'
      sse(res, '承知しました。レポートは箇条書きで書きます。', record.id)
      return
    }
    const handoffReply = naturalHandoffReply(record.lastUserText)
    if (handoffReply !== undefined) {
      record.kind = 'text'
      sse(res, handoffReply, record.id)
      return
    }
    const workReply = workReplyFor(record.lastUserText, record.userTexts, decodedText)
    if (workReply !== undefined) {
      record.kind = 'text'
      sse(res, workReply, record.id)
      return
    }
    record.kind = 'text'
    sse(res, `fake-answer[${record.lastUserText.slice(0, 4_000)}]#${record.id}`, record.id)
    return
  }
  sendJson(res, 404, { error: { message: 'not found (fake provider)' } })
}

const server = createServer((req, res) => {
  handleRequest(req, res).catch((error: unknown) => {
    const clientDisconnected = req.destroyed && !req.complete
    if (!clientDisconnected) throw error
  })
})

server.listen(port, '127.0.0.1', () => {
  console.log(`fake-provider listening on ${port}`)
})
