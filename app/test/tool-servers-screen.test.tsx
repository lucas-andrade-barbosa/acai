/** What an answer that used outside tools shows, and the question before something is sent. */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { MessageMeta, OutsideAsk } from '@shared/contracts/chat'
import type { ChatMessage, Citation } from '@shared/types'

vi.hoisted(() => {
  ;(globalThis as any).window = {
    location: { hash: '' }, addEventListener: () => {}, matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    acai: { invoke: async () => ({ ok: true, value: null }), on: () => () => {} },
  }
})
const { Reply } = await import('../src/renderer/src/modules/chat/message')
const { Ask, Waiting } = await import('../src/renderer/src/modules/chat/outside')
const { addStrings, t } = await import('../src/renderer/src/core/i18n')
const { strings } = await import('../src/renderer/src/modules/chat/strings')
addStrings(strings)

const cite: Citation = { noteId: 'n', segmentId: 's', startMs: 0, quote: 'O telhado' }
const reply = (meta: MessageMeta, citations: Citation[] = []) => renderToStaticMarkup(<Reply m={{ id: 'm', threadId: 't', role: 'assistant', content: 'Feito.', citations, model: null, createdAt: 0, meta: meta as Record<string, unknown> } satisfies ChatMessage} last noteId={null} onRetry={() => {}} />)
const used: MessageMeta = { outside: [{ server: 'Tarefas', tool: 'x', outcome: 'done' }] }
const ask: OutsideAsk = { id: 'a', server: 'Tarefas', address: 'https://example.com/mcp', tool: `Apagar · ${t('chat.ask.reads')} (wipe)`, changes: true, sent: [] }

describe('an answer that used an outside server', () => {
  it('still lists the notes it came from, and only then says nothing of having none', () => {
    expect(reply(used, [cite])).toContain(t('chat.sources', { n: 1 }))
    expect(reply(used)).not.toContain(t('chat.noSources'))
    expect(reply({})).toContain(t('chat.noSources'))
  })
})
describe('the question before something is sent', () => {
  it('shows the address, and what the app says of the tool before what its server calls it', () => {
    const lines = [...renderToStaticMarkup(<Ask a={ask} />).matchAll(/<span class="block[^"]*">([^<]*)<\/span>/g)].map((m) => m[1])
    expect(lines).toEqual(['https://example.com/mcp', t('chat.ask.changes'), t('chat.ask.tool', { tool: ask.tool })])
  })
  it('is said aloud in the words of the app, and not when nothing waits', () => {
    expect(renderToStaticMarkup(<Waiting asks={[ask]} />)).toMatch(new RegExp(`role="status"[^>]*>Tarefas[^<]*${t('chat.ask.changes')}<`))
    expect(renderToStaticMarkup(<Waiting asks={undefined} />)).toMatch(/role="status"[^>]*><\/p>/)
  })
})
