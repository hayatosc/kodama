/**
 * Streaming draft states mid-run - coverage MOVED to round-4 scenarios
 * 97 and 98 (this file is now only a pointer, 66-to-85 pointer parity).
 *
 * The round-3 blocker (single-chunk fake SSE with a uniform pre-SSE
 * delay and no thinking deltas) is gone: e2e/fake-provider.ts now
 * implements fake-streaming-chunks ('[e2e:stream] TOKEN ...' at step 0
 * emits reasoning deltas, a chunkDelayMs gap, text chunk-one, another
 * gap, chunk-two, then completion; kind 'stream'). The Appendix 104
 * spike gate proved response.reasoning_summary_text.delta works with
 * no fallback (evidence recorded in 97's header), so the mid-run draft
 * thinking item with typing dots and the draft text bubble with the
 * data-streaming marker are now observable under a >=3s chunk gap.
 *
 * Coverage now lives in:
 * - 97-streaming-draft-thinking.spec.ts: draft thinking mid-run
 *   ('考え中' + typing-dots marker) and exactly-once committed
 *   thinking/assistant/user counts on completion.
 * - 98-streaming-draft-text-commit.spec.ts: draft text chunk-one only
 *   mid-run ([data-streaming], never chunk-two), exactly-once commit,
 *   zero streaming/dots markers, identical counts after reload.
 *
 * This scenario intentionally stays an assertion-free test.fixme: it
 * claims NO browser coverage of its own, and 91 must never be weakened
 * into a fixed-sleep snapshot of the instant between delta and
 * completion.
 *
 * @module
 */
import { test } from '@playwright/test'

test.describe.serial('5. Conversation, transcript, markdown and tools (streaming drafts)', () => {
  // Superseded by 97/98 (see the module header): the chunked streaming
  // fixture landed, so draft-state browser coverage moved there.
  test.fixme('Streaming draft states mid-run (covered by 97/98 - see 97-streaming-draft-thinking.spec.ts and 98-streaming-draft-text-commit.spec.ts)', async () => {})
})
