import { providerName } from './names.js'
import type {
  ConsistencyCheck,
  ConsistencyFacts,
  ConsistencyFinding,
} from '@kodama/agents/protocol'

export const CHECK_WORDS: Record<ConsistencyCheck, string> = {
  credential_status: '再ログインが必要な認証情報',
  coverage: '認証情報のないモデル',
  stuck_purge: '停止した削除処理',
  orphan_memory: '所有者のいない記憶',
  version_drift: '未適用の設定',
}

export const CHECKS: readonly ConsistencyCheck[] = [
  'credential_status',
  'coverage',
  'stuck_purge',
  'orphan_memory',
  'version_drift',
]

const PURGE_STEP_WORDS: Record<NonNullable<ConsistencyFacts['purgeFrom']>, string> = {
  management: '設定と権限の削除',
  memory: '記憶の削除',
  archive: '履歴とファイルの削除',
  object: '使用量の取り込み',
  done: '本体の削除',
}

const HOLD_WORDS: Record<NonNullable<ConsistencyFacts['heldBy']>, string> = {
  lease: '別の削除処理が実行中の',
  stop: 'エージェントの停止を確認できていない',
  usage: '終わっていない実行がある',
  memory_job: '記憶の処理が実行中の',
}

export function findingWords(
  finding: ConsistencyFinding,
  providers?: ReadonlyMap<string, string>,
): string {
  const facts = finding.facts
  if (facts === undefined) return finding.detail
  switch (finding.check) {
    case 'credential_status':
      if (facts.credentialStatus === 'needs_reauth')
        return facts.provider === undefined
          ? '認証情報は再ログインが必要です'
          : `${providerName(facts.provider, providers)} の認証情報は再ログインが必要です`
      break
    case 'coverage':
      return facts.provider === undefined
        ? 'モデルのプロバイダーの認証情報がありません'
        : `${providerName(facts.provider, providers)} の認証情報がありません`
    case 'stuck_purge': {
      if (facts.purgeFrom === undefined) break
      const from = PURGE_STEP_WORDS[facts.purgeFrom]
      if (facts.failure !== undefined) return `${from}で止まっていて、再開できませんでした`
      const to = facts.purgeTo
      if (to === undefined) break
      if (to === 'deleted') return `${from}から再開し、削除を終えました`
      if (facts.heldBy !== undefined) {
        const hold = HOLD_WORDS[facts.heldBy]
        return to === facts.purgeFrom
          ? `${hold}ため、${from}で止まっています`
          : `${PURGE_STEP_WORDS[to]}に進みました。${hold}ため、続きを待っています`
      }
      return to === facts.purgeFrom
        ? `${from}を再開しました。続きは次の削除処理で進めます`
        : `${from}から再開し、${PURGE_STEP_WORDS[to]}に進みました`
    }
    case 'orphan_memory':
      if (facts.agentStatus === 'unregistered')
        return '登録されていないエージェントの記憶が残っています'
      if (facts.agentStatus === 'deleted') return '削除したエージェントの記憶が残っています'
      break
    case 'version_drift': {
      const { appliedVersion: applied, currentVersion: current, repush } = facts
      if (applied === undefined || current === undefined) break
      const behind = `適用済みはバージョン ${applied} です`
      if (facts.failure !== undefined)
        return `バージョン ${current} を適用し直せませんでした。${behind}`
      if (repush === undefined) break
      if (repush.appliedVersion > applied)
        return repush.appliedVersion >= current
          ? `バージョン ${current} を適用し直しました`
          : `バージョン ${repush.appliedVersion} まで適用しました。最新はバージョン ${current} です`
      if (repush.state === 'pending')
        return `バージョン ${current} は、エージェントの処理が終わってから適用されます`
      return `バージョン ${current} を適用できませんでした。${behind}`
    }
  }
  return finding.detail
}
