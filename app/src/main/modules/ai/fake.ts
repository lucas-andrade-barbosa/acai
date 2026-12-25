import { setTimeout as sleep } from 'node:timers/promises'
import type { AiRequest } from '../../services'
import type { Adapter, Exchange, StepReply, ToolResult } from './types'

/**
 * Answers without a model, for demos and tests. A feature says what the answer to its own request would look like with
 * `AiRequest.fake`; the text arrives in small pieces, as from a real model, and is always the same for the same request.
 */
export const fakeAdapter = (script: AiRequest['fake']): Adapter => ({
  models: async () => [{ id: 'demo', name: 'Demo' }],
  start: (o): Exchange => {
    let step = 0
    let results: ToolResult[] = []
    return {
      answer(r) { results = r },
      async step(): Promise<StepReply> {
        const reply = script?.({ step, results: results.map((r) => r.text) }) ?? { text: 'OK' }
        step++
        for (const piece of reply.text?.match(/\S+\s*|\s+/g) ?? []) {
          if (!o.json) { await sleep(process.env.NODE_ENV === 'test' ? 0 : 6, undefined, { signal: o.signal }); o.onText(piece) }
          o.signal.throwIfAborted()
        }
        return { text: reply.text ?? '', calls: (reply.calls ?? []).map((c, i) => ({ id: `fake_${step}_${i}`, ...c })), stopped: 'end' }
      },
    }
  },
})
