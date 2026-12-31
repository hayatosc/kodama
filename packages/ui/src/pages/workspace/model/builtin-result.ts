import { formatFailureReason } from '#shared/api/failure.js'
import { joinFacts } from '#shared/lib/facts.js'
import { formatToolDisplayName } from '#shared/lib/mcp.js'
import { MEMORY_KIND_WORDS } from '#shared/lib/memory.js'
import { isRecord } from '#shared/lib/record.js'

type Fields = Record<string, unknown>

const WEB_FAILURE_WORDS = new Map([
  ['busy', 'ほかの検索やページの取得が続いているため、実行できませんでした。'],
  ['rate_limited', '短い時間に検索やページの取得が続いたため、実行できませんでした。'],
  ['search_rate_limited', '検索サービスが混み合っています。しばらくすると使えるようになります。'],
  ['provider_rate_limited', '検索サービスの利用上限に達しました。'],
  ['provider_failed', '検索サービスが応答できませんでした。'],
  ['provider_response_invalid', '検索サービスの応答を読み取れませんでした。'],
  ['search_not_performed', '検索が実行されませんでした。'],
  ['credential_unavailable', '検索に使う認証情報を利用できませんでした。'],
  ['unsupported_credential_kind', '登録中の認証情報は検索に対応していません。'],
  ['tool_disabled', 'この機能はオフになっています。'],
  ['tool_denied', 'この機能は使用しない設定になっています。'],
  ['agent_restricted', 'エージェントが停止中のため実行できませんでした。'],
  ['unverified_url', '会話や検索結果に出ていない URL のため、開きませんでした。'],
  ['query_contains_url', '検索語に URL が含まれていたため、検索しませんでした。'],
  ['invalid_query', '検索語を読み取れませんでした。'],
  ['invalid_url', '開けない形式の URL です。'],
  ['fetch_failed', 'ページを開けませんでした。'],
  ['page_refused', 'このサイトは自動での読み取りを受け付けていません。'],
  ['unsupported_content_type', '文章として読めない種類のファイルです。'],
  ['unreadable_pdf', 'PDF を読み取れませんでした。壊れているか、パスワードが必要です。'],
  ['pdf_timeout', 'PDF の処理が重すぎて、最後まで読めませんでした。'],
  ['unsupported_charset', 'ページの文字コードに対応していません。'],
  ['invalid_encoding', 'ページの文字を読み取れませんでした。'],
  ['empty_extraction', 'ページから文章を取り出せませんでした。'],
  ['response_too_large', 'ページが大きすぎるため読み込めませんでした。'],
  ['result_too_large', '結果が大きすぎるため読み込めませんでした。'],
  ['redirect_loop', 'ページの転送が繰り返されるため開けませんでした。'],
  ['too_many_redirects', 'ページの転送が多すぎるため開けませんでした。'],
  ['invalid_redirect', 'ページの転送先が正しくないため開けませんでした。'],
  ['redirect_downgrade', '安全でない接続へ転送されるため開きませんでした。'],
  ['timeout', '時間内に応答がありませんでした。'],
  ['aborted', '途中で停止しました。'],
])

const OFFICE_WORDS = new Map([
  ['legacy_office', '古い形式か、パスワードのかかった Office ファイルのため開けませんでした'],
  ['unreadable_office', 'Office ファイルを読み取れませんでした。壊れている可能性があります'],
  ['office_too_large', 'Office ファイルが大きすぎるため開けませんでした'],
  ['office_without_text', '文字を取り出せない Office ファイルです。画像や図だけの可能性があります'],
])

const APPROVAL_WORDS = new Map([
  ['pending', '承認待ち'],
  ['approved', '承認済み'],
  ['denied', '拒否'],
  ['consumed', '承認して実行済み'],
  ['expired', '期限切れ'],
  ['not_found', '承認が見つかりません'],
])

const JOB_WORDS = new Map([
  ['queued', '記憶の保存を待っています'],
  ['running', '記憶を保存しています'],
  ['not_found', '記憶の保存依頼が見つかりません'],
  ['persisted', '記憶を保存しました'],
  ['declined', '記憶は保存されませんでした'],
  ['conflict', '記憶は保存されませんでした'],
  ['failed', '記憶を保存できませんでした'],
])

const memoryKinds = new Map<unknown, string>(Object.entries(MEMORY_KIND_WORDS))

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const records = (value: unknown): Fields[] => (Array.isArray(value) ? value.filter(isRecord) : [])
const paragraphs = (parts: readonly (string | false)[]): string =>
  parts.filter(Boolean).join('\n\n')

function parsed(output: string): unknown {
  try {
    return JSON.parse(output)
  } catch {
    return undefined
  }
}

function searchText(data: Fields): string {
  const sources = records(data.sources)
    .map((source) => [text(source.title), text(source.url)])
    .map(([title, url]) => (title === url ? url : [title, url].filter(Boolean).join('\n')))
    .filter(Boolean)
  return (
    paragraphs([
      text(data.answer),
      data.answerTruncated === true && '（続きを省略しました）',
      sources.length > 0 && `出典\n${sources.join('\n')}`,
    ]) || '検索結果はありませんでした'
  )
}

function pageText(data: Fields): string {
  return (
    paragraphs([
      text(data.title),
      text(data.text),
      data.truncated === true && '（続きを省略しました）',
    ]) || 'ページに文章はありませんでした'
  )
}

function fileNames(files: unknown): string {
  return records(files)
    .map((file) => text(file.filename))
    .filter(Boolean)
    .join('\n')
}

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu

export type ToolFile = { artifactId: string; filename: string }

export function createdFiles(name: string, args: Fields, output: string): ToolFile[] {
  // Without `files`, execute_code returns whatever its program returned.
  const listed = name === 'send_outbox' || (name === 'execute_code' && Array.isArray(args.files))
  if (name !== 'create_artifact' && !listed) return []
  const value = parsed(output)
  if (!isRecord(value)) return []
  const files = new Map<string, ToolFile>()
  for (const file of name === 'create_artifact' ? [value] : records(value.files)) {
    const artifactId = text(file.artifactId)
    const filename = text(file.filename)
    if (UUID.test(artifactId) && filename) files.set(artifactId, { artifactId, filename })
  }
  return [...files.values()]
}

function codeText(result: Fields): string {
  const value = 'resultPreview' in result ? result.resultPreview : result.result
  const files = fileNames(result.files)
  return paragraphs([
    (value != null || !files) &&
      (typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 2)),
    result.truncated === true && '（結果の一部を省略しました）',
    files && `作成したファイル\n${files}`,
  ])
}

function artifactText(value: Fields): string {
  const content = isRecord(value.content) ? value.content : {}
  const name = isRecord(value.artifact) ? text(value.artifact.filename) : ''
  return paragraphs([
    name,
    content.status === 'text'
      ? text(content.text) || '（空のファイル）'
      : content.status === 'pdf_without_text'
        ? '文字を取り出せない PDF です。スキャンした画像か、対応していない形式の可能性があります'
        : content.status === 'unreadable_pdf'
          ? 'PDF を読み取れませんでした。壊れているか、パスワードが必要です'
          : content.status === 'pdf_timeout'
            ? 'PDF の処理が重すぎて、最後まで読めませんでした'
            : (OFFICE_WORDS.get(text(content.status)) ?? '文章として表示できないファイルです'),
    content.truncated === true && '（続きを省略しました）',
  ])
}

function memorySearchText(output: string): string {
  if (output.trim() === 'No matching memory.') return '一致する記憶はありません'
  return output.replaceAll(/^- \[(\w+)\] /gmu, (line, kind: string) => {
    const word = memoryKinds.get(kind)
    return word ? `${word}\u3000` : line
  })
}

function approvalText(call: Fields): string {
  return joinFacts([
    text(call.toolName) && formatToolDisplayName(text(call.toolName)),
    APPROVAL_WORDS.get(text(call.state)),
  ])
}

function rows(lines: readonly string[], empty: string, more: unknown): string {
  const shown = lines.filter(Boolean)
  if (more) shown.push('次のページがあります')
  return shown.join('\n') || empty
}

export function webFailure(name: string, output: string): string | undefined {
  if (name !== 'web_search' && name !== 'web_fetch') return undefined
  const value = parsed(output)
  if (!isRecord(value)) return undefined
  const failures = records(value.results).map((search) => webFailure(name, JSON.stringify(search)))
  if (failures.length > 0 && failures.every((failure) => failure !== undefined)) return failures[0]
  if (typeof value.error !== 'string') return undefined
  return (
    WEB_FAILURE_WORDS.get(value.error) ??
    (name === 'web_search' ? '検索できませんでした。' : formatFailureReason('web_failed'))
  )
}

function workspaceText(workspace: Record<string, unknown>): string {
  return joinFacts([
    text(workspace.name),
    workspace.status === 'archived' && 'アーカイブ済み',
    workspace.working === true && '返信中',
    records(workspace.members)
      .map((member) => text(member.displayName))
      .filter(Boolean)
      .join('、'),
    text(workspace.goals),
  ])
}

export function builtinResult(name: string, output: string): string | undefined {
  if (name === 'memory_search') return memorySearchText(output)
  const value = parsed(output)
  if (name === 'list_artifacts' && Array.isArray(value))
    return fileNames(value) || 'ファイルはありません'
  if (!isRecord(value)) return undefined
  if ((name === 'web_search' || name === 'web_fetch') && Array.isArray(value.results))
    return records(value.results)
      .map((one) => {
        const each = JSON.stringify(one)
        const title = text(one.query) ? `「${text(one.query)}」` : text(one.url)
        return paragraphs([title, webFailure(name, each) ?? builtinResult(name, each) ?? false])
      })
      .join('\n\n')
  switch (name) {
    case 'web_search':
      return isRecord(value.data) ? searchText(value.data) : undefined
    case 'web_fetch':
      return isRecord(value.data) ? pageText(value.data) : undefined
    case 'execute_code':
      return Array.isArray(value.files) ? codeText(value) : undefined
    case 'create_artifact':
      return text(value.filename) ? `「${text(value.filename)}」を保存しました` : undefined
    case 'read_artifact':
      return artifactText(value)
    case 'delete_artifact':
      if (value.restored === true) return `「${text(value.filename)}」を元に戻しました`
      return value.deleted === true ? 'ファイルを削除しました' : undefined
    case 'memory_list':
      return rows(
        records(value.memories).map((memory) =>
          joinFacts([memoryKinds.get(memory.kind), text(memory.content)]),
        ),
        'まだ何も覚えていません',
        undefined,
      )
    case 'memory_job_status':
      return JOB_WORDS.get(text(value.status === 'settled' ? value.outcome : value.status))
    case 'list_skills':
      return rows(
        records(value.skills).map((skill) =>
          joinFacts([text(skill.name), text(skill.description)]),
        ),
        'スキルはありません',
        value.nextCursor,
      )
    case 'list_approvals':
      return rows(records(value.calls).map(approvalText), '承認待ちはありません', value.nextCursor)
    case 'approval_status':
      return approvalText(value) || undefined
    case 'get_usage':
      return `入力 ${Number(value.inputTokens).toLocaleString('ja-JP')} トークン\n出力 ${Number(value.outputTokens).toLocaleString('ja-JP')} トークン`
    case 'runtime_info':
      return typeof value.configVersion === 'number'
        ? `設定はバージョン ${value.configVersion} で動作中です`
        : undefined
    case 'discover_workspaces':
      return rows(
        records(value.workspaces).map(workspaceText),
        'ワークスペースは見つかりませんでした',
        value.nextCursor,
      )
    case 'workspace_overview':
    case 'workspace_status':
      return value.available === true
        ? [
            workspaceText(value),
            ...records(value.decisions).map((decision) =>
              joinFacts(['決定事項', text(decision.content)]),
            ),
          ].join('\n')
        : 'このワークスペースの内容は確認できません'
    default:
      return undefined
  }
}
