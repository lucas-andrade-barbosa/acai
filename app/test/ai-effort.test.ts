import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { cutEffort, readableModel, withEffort } from '@shared/ai-models'
import { aiContract, type ProviderId } from '@shared/contracts/ai'
import { aiModule } from '@main/modules/ai'
import { claudeCode } from '@main/modules/ai/programs/claude'
import { choices } from '@main/modules/ai/programs/claude-models'
import { claudeEfforts, geminiEfforts, openaiEfforts } from '@main/modules/ai/efforts'
import { fakeAiServer, type Reply, type Seen } from './fakes/ai-server'
import { testHost } from './helpers'

let t: ReturnType<typeof testHost>
let closers: (() => unknown)[] = []
afterEach(async () => { await t?.dispose(); for (const close of closers.splice(0)) await close() })

const api = () => t.client(aiContract)
const ai = () => t.host.ctx('test').use('ai')
const ask = [{ role: 'user' as const, content: 'oi' }]

describe('a model and its effort', () => {
  it('are written as one, and names with their own marks are left whole', () => {
    expect(cutEffort('anthropic/claude-opus-5-6#xhigh')).toEqual({ ref: 'anthropic/claude-opus-5-6', effort: 'xhigh' })
    expect(cutEffort('custom/meu#modelo')).toEqual({ ref: 'custom/meu#modelo', effort: null })
    expect(withEffort('openai/gpt-6.2-sol#low', 'max')).toBe('openai/gpt-6.2-sol#max')
    expect(withEffort('openai/gpt-6.2-sol#low', null)).toBe('openai/gpt-6.2-sol')
  })
  it.each([
    ['claude-opus-5-6', 'Claude Opus 5.6'], ['claude-haiku-4-5-20251001', 'Claude Haiku 4.5 (2025-10-01)'], ['claude-sonnet-5', 'Claude Sonnet 5'], ['opus', 'Claude Opus'],
    ['anthropic/claude-opus-5.6', 'Claude Opus 5.6'], ['gpt-6.2-sol', 'GPT-6.2 Sol'], ['gpt-5.4-2026-03-05', 'GPT-5.4 (2026-03-05)'], ['openai/gpt-oss-120b', 'GPT OSS 120B'], ['o3', 'o3'],
    ['gemini-3.8-flash', 'Gemini 3.8 Flash'], ['grok-4.7', 'Grok 4.7'], ['deepseek-v4-pro', 'DeepSeek V4 Pro'], ['muse-spark-1.3', 'Muse Spark 1.3'], ['kimi-k3.1-pro', 'Kimi K3.1 Pro'],
  ])('%s is shown as %s', (id, name) => { expect(readableModel(id)).toBe(name) })
  it('has only the levels its maker documents', () => {
    expect(claudeEfforts('claude-opus-5-6')).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(claudeEfforts('claude-sonnet-4-6')).toEqual(['low', 'medium', 'high', 'max'])
    expect(claudeEfforts('claude-haiku-4-5-20251001')).toEqual([])
    expect(openaiEfforts('gpt-6.2-sol')).toContain('max')
    expect(openaiEfforts('gpt-5.5')).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(openaiEfforts('gpt-5.5-pro')).toEqual(['medium', 'high', 'xhigh'])
    expect(openaiEfforts('gpt-5-chat-latest')).toEqual([])
    expect(openaiEfforts('gpt-4.1')).toEqual([])
    expect(geminiEfforts('gemini-3-pro-preview')).toEqual(['low', 'high'])
    expect(geminiEfforts('gemini-nano-banana-3')).toEqual([])
  })
})

async function connect(id: ProviderId, script?: (seen: Seen) => Reply) {
  const server = await fakeAiServer(script)
  closers.push(server.close)
  t.host.settings.set('ai.urls', { ...t.host.settings.get<Record<string, string>>('ai.urls'), [id]: server.url })
  if (id === 'custom') await api().setUrl({ provider: 'custom', url: server.url }); else await api().setKey({ provider: id, key: 'sk-1' })
  return server.seen
}

describe('what each service is sent', () => {
  beforeEach(() => { t = testHost([aiModule({ programs: {} })]) })

  it.each([
    ['anthropic', 'claude-opus-5-6', 'max', { output_config: { effort: 'max' }, max_tokens: 64_000 }],
    ['openai', 'gpt-6.2-sol', 'max', { reasoning: { effort: 'max' } }],
    ['openrouter', 'anthropic/claude-opus-5.6', 'max', { reasoning: { effort: 'max' } }],
    ['gemini', 'gemini-helium', 'xhigh', { reasoning_effort: 'xhigh' }],
    ['xai', 'grok-4.7', 'max', { reasoning_effort: 'max' }],
    ['deepseek', 'deepseek-v4-pro', 'max', { reasoning_effort: 'max' }],
    ['groq', 'openai/gpt-oss-120b', 'high', { reasoning_effort: 'high' }],
  ] as const)('%s: the effort chosen, in the field it reads', async (id, model, effort, sent) => {
    const seen = await connect(id)
    const reply = await ai().complete({ messages: ask, model: `${id}/${model}#${effort}` })
    expect(seen[0]!.body).toMatchObject({ model, ...sent })
    // the effort is no part of the model's name for whoever keeps it
    expect(reply.model).toBe(`${id}/${model}`)
  })

  it.each([
    ['anthropic', { output_config: { effort: 'medium' }, max_tokens: 48_000 }, { output_config: { effort: 'low' }, max_tokens: 4100 }],
    ['openai', { reasoning: { effort: 'medium' } }, { reasoning: { effort: 'low' }, max_output_tokens: 4100 }],
  ] as const)('%s: without a choice, the same as always', async (id, careful, quick) => {
    const seen = await connect(id)
    await ai().complete({ messages: ask })
    await ai().complete({ messages: ask, tier: 'fast', maxTokens: 100 })
    expect(seen[0]!.body).toMatchObject(careful)
    expect(seen[1]!.body).toMatchObject(quick)
  })

  it.each(['xai', 'gemini', 'openrouter', 'custom'] as const)('%s: without a choice, no field for it', async (id) => {
    const seen = await connect(id)
    await ai().complete({ messages: ask, model: `${id}/m`, maxTokens: 100 })
    expect(seen[0]!.body).not.toHaveProperty('reasoning_effort')
    expect(seen[0]!.body).not.toHaveProperty('reasoning')
    expect(seen[0]!.body.max_tokens).toBe(4100)
  })

  it('leaves the effort out for a model that does not take the usual one', async () => {
    const seen = await connect('openai')
    await ai().complete({ messages: ask, model: 'openai/gpt-5.5-pro', tier: 'fast' })
    await ai().complete({ messages: ask, model: 'openai/gpt-4.1' })
    expect(seen.map((s) => 'reasoning' in s.body)).toEqual([false, false])
  })

  it('an effort alone is for the usual model, over the one it has in the settings', async () => {
    const seen = await connect('openai')
    await api().setModel({ tier: 'smart', model: 'openai/gpt-6.2-sol#low' })
    await ai().complete({ messages: ask })
    await ai().complete({ messages: ask, model: '#high' })
    expect(seen.map((s) => [s.body.model, s.body.reasoning])).toEqual([['gpt-6.2-sol', { effort: 'low' }], ['gpt-6.2-sol', { effort: 'high' }]])
    // consents name the service and the model, so an effort asks for none of them again
    expect(ai().destination()).toMatchObject({ provider: 'openai', model: 'gpt-6.2-sol' })
  })
})

describe('an effort that does not suit', () => {
  beforeEach(() => { t = testHost([aiModule({ programs: {} })]); t.host.settings.declare({ 'chat.model': z.string().default('') }) })
  const inChat = (set?: string) => { if (set !== undefined) t.host.settings.set('chat.model', set); return t.host.settings.get<string>('chat.model') }
  const effortIn = ({ body }: Seen) => (body.output_config as { effort?: string } | undefined)?.effort ?? (body.reasoning as { effort?: string } | undefined)?.effort ?? body.reasoning_effort

  it.each([['gemini', 'gemini-helium', 'max'], ['openai', 'gpt-4.1', 'high'], ['groq', 'openai/gpt-oss-120b', 'max']] as const)('%s: a level the model lacks is not sent', async (id, model, effort) => {
    const seen = await connect(id)
    await ai().complete({ messages: ask, model: `${id}/${model}#${effort}` })
    await api().setModel({ tier: 'smart', model: `${id}/${model}` })
    await ai().complete({ messages: ask, model: `#${effort}` })
    expect(seen.map(effortIn)).toEqual([undefined, undefined])
  })
  it.each([['xai', 'gpt-6.2-sol'], ['custom', 'gemma4:e4b'], ['anthropic', 'claude-mythos-5-2']] as const)('%s: one that its list says nothing of is not taken for a model without levels', async (id, model) => {
    await connect(id)
    await api().setModel({ tier: 'smart', model: `${id}/${model}` })
    inChat('#high')
    await api().models({ provider: id })
    expect(await api().efforts({ model: `${id}/${model}` })).toBeNull()
    expect(inChat()).toBe('#high')
  })

  it.each([['anthropic', 'claude-opus-5-6'], ['openai', 'gpt-6.2-sol'], ['xai', 'grok-4.7'], ['openrouter', 'maker/new'], ['custom', 'gemma4:e4b']] as const)('%s: refused, the question is asked once more without it, tools and all', async (id, model) => {
    let step = 0
    const seen = await connect(id, (s) => (effortIn(s) ? { status: 400, type: 'invalid_request_error', message: 'effort is not supported' } : step++ ? { text: 'Pronto.' } : { calls: [{ name: 'now', input: {} }] }))
    const reply = await ai().complete({ messages: ask, model: `${id}/${model}#max`, tools: [{ name: 'now', description: 'The time', input: { type: 'object', properties: {} }, run: () => Promise.resolve('noon') }] })
    expect(reply.text).toBe('Pronto.')
    // and not tried again in the next step
    expect(seen.map((s) => [effortIn(s), (s.body.tools as unknown[]).length])).toEqual([['max', 1], [undefined, 1], [undefined, 1]])
  })
  it('a request refused for another reason still fails, after one more try', async () => {
    const seen = await connect('xai', () => ({ status: 400, message: 'no pictures' }))
    await expect(ai().complete({ messages: ask, model: 'xai/grok-4.7#max' })).rejects.toMatchObject({ code: 'ai_refused_request' })
    await expect(ai().complete({ messages: ask, model: 'xai/grok-4.7' })).rejects.toMatchObject({ code: 'ai_refused_request' })
    expect(seen.map(effortIn)).toEqual(['max', undefined, undefined])
  })

  // a service that takes neither the field for JSON nor every effort, and may not say which of the two it refused
  const picky = (refuses: { json?: boolean; effort?: boolean }, words = () => 'invalid request') => (s: Seen): Reply => {
    const json = !!s.body.response_format || !!s.body.text, effort = !!effortIn(s)
    return json && refuses.json || effort && refuses.effort ? { status: 400, message: words() } : { text: '{"n":1}' }
  }
  const shape = { name: 'n', schema: z.object({ n: z.number() }), jsonSchema: { type: 'object', properties: { n: { type: 'number' } } } }
  const sent = (seen: Seen[]) => seen.map((s) => [!!s.body.response_format, effortIn(s) ?? null])
  it.each([
    ['only the field for JSON, and the effort stays', { json: true }, 'invalid request', [[true, 'max'], [false, 'max']]],
    ['only the effort, in words that tell nothing', { effort: true }, 'invalid request', [[true, 'max'], [false, 'max'], [false, null]]],
    ['only the field for JSON, and names a model', { json: true }, 'maker/m-thinking cannot do this', [[true, 'max'], [false, 'max']]],
    ['only the effort, and says so', { effort: true }, 'reasoning_effort is not supported', [[true, 'max'], [true, null]]],
    ['both', { json: true, effort: true }, 'invalid request', [[true, 'max'], [false, 'max'], [false, null]]],
    ['both, and says so of the effort first', { json: true, effort: true }, 'unknown effort', [[true, 'max'], [true, null], [false, null]]],
  ] as const)('a service refuses %s', async (_, refuses, words, expected) => {
    const seen = await connect('custom', picky(refuses, () => words))
    expect(await ai().json({ messages: ask, model: 'custom/m#max', ...shape })).toEqual({ n: 1 })
    expect(sent(seen)).toEqual(expected)
  })

  it('refused, whoever asked is told once, and it is neither sent nor shown again', async () => {
    const seen = await connect('custom', picky({ effort: true }, () => 'unknown effort'))
    await api().setModel({ tier: 'smart', model: 'custom/m#max' }); await api().setModel({ tier: 'fast', model: 'custom/m#high' })
    inChat('custom/m#max')
    expect(await ai().complete({ messages: ask, model: 'custom/m#max' })).toMatchObject({ model: 'custom/m', withoutEffort: 'refused' })
    expect(inChat()).toBe('custom/m')
    // the one that was refused, and no other
    expect(await api().status()).toMatchObject({ smart: 'custom/m', fast: 'custom/m#high' })
    expect(await ai().complete({ messages: ask, model: inChat() })).not.toHaveProperty('withoutEffort')
    expect(seen.map(effortIn)).toEqual(['max', undefined, undefined])
    // a recipe still asks for it: known by now, so no request is spent on it, and the person is told
    expect(await ai().complete({ messages: ask, model: 'custom/m#max' })).toMatchObject({ withoutEffort: 'refused' })
    expect(seen).toHaveLength(4)
    // for the usual model, chosen alone
    inChat('#high')
    await ai().complete({ messages: ask, model: '#high' })
    expect(inChat()).toBe('')
    // another server is another service
    await api().setUrl({ provider: 'custom', url: 'http://127.0.0.1:1' })
    inChat('custom/m#max')
    await api().setModel({ tier: 'fast', model: '' })
    expect(inChat()).toBe('custom/m#max')
  })
  it.each([
    ['one that passed, and says nothing', 'Provider returned error'],
    ['one about the effort together with tools', 'reasoning_effort is not supported with function tools'],
    ['one about a field for thinking, which may be another', 'thinking is not supported'],
  ])('after %s, the choice stays, is asked for again the next time, and only that answer says so', async (_, words) => {
    let refusals = 0
    const seen = await connect('custom', () => (refusals++ ? { text: 'Oi.' } : { status: 400, message: words }))
    await api().setModel({ tier: 'smart', model: 'custom/m#max' })
    inChat('#max')
    expect(await ai().complete({ messages: ask, model: '#max' })).toMatchObject({ text: 'Oi.', withoutEffort: 'unsure' })
    expect(inChat()).toBe('#max')
    expect(await api().status()).toMatchObject({ smart: 'custom/m#max' })
    expect(await api().efforts({ model: 'custom/m' })).toBeNull()
    expect(await ai().complete({ messages: ask, model: '#max' })).not.toHaveProperty('withoutEffort')
    expect(seen.map(effortIn)).toEqual(['max', undefined, 'max'])
  })
  it('stays when the field for JSON had to go too, though the service named the effort first', async () => {
    const seen = await connect('custom', picky({ json: true, effort: true }, () => 'unknown effort'))
    await api().setModel({ tier: 'smart', model: 'custom/m#max' })
    await ai().json({ messages: ask, ...shape })
    expect(await api().status()).toMatchObject({ smart: 'custom/m#max' })
    // by itself it is told apart
    expect(await ai().complete({ messages: ask })).toMatchObject({ withoutEffort: 'refused' })
    expect(await api().status()).toMatchObject({ smart: 'custom/m' })
    expect(sent(seen).slice(3)).toEqual([[false, 'max'], [false, null]])
  })
  it('refused, it leaves the levels the menu offers', async () => {
    await connect('anthropic', (s) => (effortIn(s) === 'max' ? { status: 400, type: 'invalid_request_error', message: 'output_config.effort: max is not supported' } : { text: 'Oi.' }))
    await ai().complete({ messages: ask, model: 'anthropic/claude-opus-5-6#max' })
    expect(await api().efforts({ model: 'anthropic/claude-opus-5-6' })).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect((await api().models({ provider: 'anthropic' })).find((m) => m.id === 'claude-opus-5-6')!.efforts).toEqual(['low', 'medium', 'high', 'xhigh'])
  })
  it('stays, and nothing is said, when the question failed without it too or it was accepted', async () => {
    await connect('custom', (s) => (JSON.stringify(s.body.messages).includes('foto') ? { status: 400, message: 'no' } : { text: 'Oi.' }))
    inChat('custom/m#max')
    await expect(ai().complete({ messages: [{ role: 'user', content: 'foto' }], model: 'custom/m#max' })).rejects.toMatchObject({ code: 'ai_refused_request' })
    expect(inChat()).toBe('custom/m#max')
    expect(await ai().complete({ messages: ask, model: 'custom/m#max' })).not.toHaveProperty('withoutEffort')
  })

  it('chosen alone in a conversation, it goes when the usual model changes to one that lacks it', async () => {
    await connect('openai')
    inChat('#max')
    await api().setModel({ tier: 'smart', model: 'openai/gpt-5.6-sol' })
    expect(inChat()).toBe('#max')
    await api().setModel({ tier: 'smart', model: 'openai/gpt-5.5' })
    expect(inChat()).toBe('')
  })
  it('the model chosen in a conversation goes with its service, and stays with any other', async () => {
    await connect('openai'); await connect('xai'); await connect('custom')
    inChat('xai/grok-4.7#high')
    await api().removeKey({ provider: 'openai' })
    expect(inChat()).toBe('xai/grok-4.7#high')
    await api().removeKey({ provider: 'xai' })
    expect(inChat()).toBe('')
    inChat('custom/gemma4:e4b')
    await api().setUrl({ provider: 'custom', url: 'http://127.0.0.1:1' })
    expect(inChat()).toBe('')
  })

  it('one that cannot be asked goes when another service is connected', async () => {
    inChat('chatgpt/gpt-6-luna#high')
    await connect('openai')
    expect(inChat()).toBe('')
    inChat('chatgpt/gpt-6-luna')
    // its first list of models is what makes a server of the person's own take over
    const own = await fakeAiServer()
    closers.push(own.close)
    await api().setUrl({ provider: 'custom', url: own.url })
    expect(inChat()).toBe('chatgpt/gpt-6-luna')
    await api().models({ provider: 'custom' })
    expect(inChat()).toBe('')
    inChat('openai/gpt-6-luna')
    await connect('xai')
    expect(inChat()).toBe('openai/gpt-6-luna')
  })

  it('the test asks as real use does', async () => {
    const seen = await connect('openai')
    await api().setModel({ tier: 'smart', model: 'openai/gpt-6.2-sol#xhigh' })
    expect(await api().test({ provider: 'openai' })).toMatchObject({ ok: true, model: 'gpt-6.2-sol' })
    await api().setModel({ tier: 'smart', model: 'openai/gpt-6.2-sol' })
    await api().test({ provider: 'openai' })
    await ai().complete({ messages: ask })
    expect(seen.map(effortIn)).toEqual(['xhigh', 'medium', 'medium'])
  })
  it('what has to answer in seconds does not wait for a long one', async () => {
    const seen = await connect('openai')
    for (const effort of ['#max', '#high', '#medium', '']) {
      await api().setModel({ tier: 'fast', model: `openai/gpt-6-luna${effort}` })
      await ai().complete({ messages: ask, tier: 'fast', quick: true })
    }
    expect(seen.map(effortIn)).toEqual(['low', 'low', 'medium', 'low'])
  })
})

describe('the models of each service', () => {
  beforeEach(() => { t = testHost([aiModule({ programs: {} })]) })
  let asked: string[] = []
  async function lists(id: ProviderId, answers: Record<string, unknown>) {
    asked = []
    const server: Server = createServer((req, res) => {
      let raw = ''
      req.on('data', (d: Buffer) => { raw += d.toString() })
      req.on('end', () => {
        const path = req.url!.split('?')[0]!, name = path === '/api/show' ? (JSON.parse(raw) as { model: string }).model : path
        asked.push(name)
        res.writeHead(name in answers ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(answers[name] ?? {}))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    closers.push(() => new Promise((resolve) => server.close(resolve)))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    t.host.settings.set('ai.urls', { [id]: url })
    if (id === 'ollama') await api().setUrl({ provider: id, url: `${url}/v1` }); else await api().setKey({ provider: id, key: 'sk-1' })
    return api().models({ provider: id })
  }

  it('Claude says what each takes, and older answers are filled in', async () => {
    const yes = { supported: true }
    expect(await lists('anthropic', { '/v1/models': { data: [
      { id: 'claude-opus-9', display_name: 'Claude Opus 9', capabilities: { effort: { supported: true, low: yes, medium: yes, high: yes, max: { supported: false } } } },
      { id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6' },
    ] } })).toEqual([
      { id: 'claude-opus-9', name: 'Claude Opus 9', efforts: ['low', 'medium', 'high'] },
      { id: 'claude-opus-5-6', name: 'Claude Opus 5.6', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    ])
  })
  it('Grok says so too, and what does not write text is left out', async () => {
    expect(await lists('xai', { '/models': { data: [{ id: 'grok-4.7', capabilities: { reasoning_effort: ['none', 'low', 'high'] } }, { id: 'grok-imagine-image' }] } }))
      .toEqual([{ id: 'grok-4.7', name: 'Grok 4.7', efforts: ['low', 'high'] }])
    expect(await api().efforts({ model: 'xai/grok-4.7' })).toEqual(['low', 'high'])
  })
  it('OpenRouter lists hundreds, each with its levels', async () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ id: `maker/m${i}`, name: `Maker: M${i}` }))
    const found = await lists('openrouter', { '/models': { data: [{ id: 'a/x', name: 'A: X', reasoning: { supported_efforts: ['high', 'none'] } }, { id: 'a/y', name: 'A: Y', reasoning: { supported_efforts: null } }, ...many] } })
    expect(found).toHaveLength(302)
    expect(found.slice(0, 3).map((m) => m.efforts)).toEqual([['high'], ['low', 'medium', 'high', 'xhigh', 'max'], []])
  })
  it('Ollama is asked about each model, and its names are left as they are', async () => {
    expect(await lists('ollama', { '/v1/models': { data: [{ id: 'gpt-oss:20b' }, { id: 'gemma4:e4b' }, { id: 'nomic-embed' }] }, 'gpt-oss:20b': { thinking: { values: ['low', 'medium', 'high'], default: 'medium' } }, 'gemma4:e4b': { thinking: { values: [false, true], default: true } } }))
      .toEqual([{ id: 'gpt-oss:20b', name: 'gpt-oss:20b', efforts: ['low', 'medium', 'high'] }, { id: 'gemma4:e4b', name: 'gemma4:e4b', efforts: [] }, { id: 'nomic-embed', name: 'nomic-embed', efforts: null }])
    // opening the menu again does not ask about those that answered
    expect(asked.filter((name) => !name.startsWith('/')).sort()).toEqual(['gemma4:e4b', 'gpt-oss:20b', 'nomic-embed'])
    expect((await api().models({ provider: 'ollama' }))[0]!.efforts).toEqual(['low', 'medium', 'high'])
    expect(asked.filter((name) => !name.startsWith('/'))).toHaveLength(4)
    // the one that did not answer is not known, rather than without levels
    expect(await Promise.all(['gemma4:e4b', 'nomic-embed'].map((m) => api().efforts({ model: `ollama/${m}` })))).toEqual([[], null])
  })
})

describe('the models of Claude Code', () => {
  let dir: string, log: string, set: NodeJS.ProcessEnv
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'acai-test-effort-')); log = join(dir, 'log')
    closers.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 12 }))
    const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ANTHROPIC|CLAUDE)/.test(name)))
    // what a test sets here, the program is started with
    set = clean
    const program = () => claudeCode(async () => ({ command: process.execPath, prefix: [join(import.meta.dirname, 'fakes', 'claude.mjs'), 'ok', log] }), { env: set, tmp: dir })
    t = testHost([aiModule({ get programs() { return { anthropic: program() } } })])
    t.host.settings.declare({ 'chat.model': z.string().default('') })
  })
  const lines = (file: string) => readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[]; request?: unknown; effort?: string; fallback?: string })

  it('come from the program, by name and version, with the earlier ones after them', async () => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    const found = await api().models({ provider: 'anthropic' })
    expect(found.filter((m) => m.latest).map((m) => [m.id, m.name])).toEqual([['opus', 'Claude Opus 5.5'], ['sonnet', 'Claude Sonnet 5.5'], ['haiku', 'Claude Haiku 4.5 (2025-10-01)']])
    expect(found.find((m) => m.id === 'opus')!.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(found.find((m) => m.id === 'haiku')!.efforts).toEqual([])
    expect(found.find((m) => m.id === 'claude-opus-4-6')).toEqual({ id: 'claude-opus-4-6', name: 'Claude Opus 4.6', efforts: ['low', 'medium', 'high', 'max'] })
    // what this copy of the program is too old for
    expect(found.filter((m) => m.outdated).map((m) => m.name)).toEqual(['Claude Opus 5.6', 'Claude Sonnet 5.6'])
    // asked for its settings only, as locked as for a question, and with no question
    const [list] = lines(`${log}.list`)
    expect(list!.request).toEqual({ subtype: 'initialize' })
    expect(list!.args.join(' ')).toContain('--strict-mcp-config --setting-sources  --safe-mode')
    // the page is told which version a short name stands for, and nothing of the account
    const status = await api().status()
    expect(status.providers.find((p) => p.id === 'anthropic')!.program!.latest).toMatchObject({ opus: 'Claude Opus 5.5', sonnet: 'Claude Sonnet 5.5' })
    expect(JSON.stringify([found, status])).not.toContain('ana@example.com')
    // and it is not asked again each time
    await api().models({ provider: 'anthropic' })
    expect(lines(`${log}.list`)).toHaveLength(1)
  })

  it('are asked for with the effort chosen, and only then', async () => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    await ai().complete({ messages: ask })
    expect((await ai().complete({ messages: ask, model: 'anthropic/claude-opus-4-8#xhigh' })).model).toBe('anthropic/claude-opus-4-8')
    const [plain, chosen] = lines(log)
    expect(plain!.args).not.toContain('--effort')
    expect(chosen!.args.slice(-4)).toEqual(['--model', 'claude-opus-4-8', '--effort', 'xhigh'])
    // a model the plan lacks is not swapped for another in silence
    expect(chosen!.fallback).toBe('1')
  })

  it('keep the effort and version picked when the plan is confirmed again, and leave with it', async () => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    await api().setModel({ tier: 'smart', model: 'anthropic/claude-opus-4-8#high' }); await api().setModel({ tier: 'fast', model: 'anthropic/haiku#low' })
    expect(await api().connectProgram({ provider: 'anthropic', accepted: [] })).toMatchObject({ smart: 'anthropic/claude-opus-4-8#high', fast: 'anthropic/haiku#low' })
    t.host.settings.set('ai.urls', { anthropic: 'http://127.0.0.1:1' })
    // the service knows the full name, and not the short one
    expect(await api().setKey({ provider: 'anthropic', key: 'sk-1' })).toMatchObject({ smart: 'anthropic/claude-opus-4-8#high', fast: 'anthropic/claude-haiku-5-5' })
  })

  it('leave a conversation when the other way of asking does not know them', async () => {
    const inChat = (set?: string) => { if (set !== undefined) t.host.settings.set('chat.model', set); return t.host.settings.get<string>('chat.model') }
    t.host.settings.set('ai.urls', { anthropic: 'http://127.0.0.1:1' })
    await api().setKey({ provider: 'anthropic', key: 'sk-1' })
    inChat('anthropic/claude-opus-5-6')
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    // this copy of the program is too old for that one
    expect(inChat()).toBe('')
    inChat('anthropic/opus#high')
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    expect(inChat()).toBe('anthropic/opus#high')
    await api().setKey({ provider: 'anthropic', key: 'sk-1' })
    expect(inChat()).toBe('')
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    inChat('anthropic/claude-opus-4-8')
    await api().setKey({ provider: 'anthropic', key: 'sk-1' })
    expect(inChat()).toBe('anthropic/claude-opus-4-8')
    await api().removeKey({ provider: 'anthropic' })
    expect(inChat()).toBe('')
  })

  it.each([
    ['anthropic/claude-opus-4-8#high', 'anthropic/claude-opus-4-8#high'],
    // what its short name stands for, which the list does not repeat; and the same without its date
    ['anthropic/claude-opus-5-5#max', 'anthropic/claude-opus-5-5#max'], ['anthropic/claude-haiku-4-5', 'anthropic/claude-haiku-4-5'],
    ['anthropic/claude-mythos-5-2', ''], ['anthropic/claude-3-opus-20240229', ''],
  ])('connected for the first time, the program is still asked for %s in a conversation when it takes it', async (before, after) => {
    t.host.settings.set('ai.urls', { anthropic: 'http://127.0.0.1:1' })
    await api().setKey({ provider: 'anthropic', key: 'sk-1' })
    t.host.settings.set('chat.model', before)
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    expect(t.host.settings.get('chat.model')).toBe(after)
  })
  it('that did not tell give the conversation back to the usual model', async () => {
    set.FAKE_CLAUDE_MODELS = 'none'
    t.host.settings.set('ai.urls', { anthropic: 'http://127.0.0.1:1' })
    await api().setKey({ provider: 'anthropic', key: 'sk-1' })
    t.host.settings.set('chat.model', 'anthropic/claude-opus-4-8')
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    expect(t.host.settings.get('chat.model')).toBe('')
  })

  it('are those of an updated program once it takes them', () => {
    const offered = [{ value: 'opus', resolvedModel: 'claude-opus-5-5', supportedEffortLevels: ['low'] }]
    expect(choices(offered, '2.1.353').find((m) => m.id === 'claude-opus-5-6')!.outdated).toBe(true)
    // new enough, and still another behind the short name: kept back by an organization, say
    expect(choices(offered, '2.1.354').find((m) => m.id === 'claude-opus-5-6')).toEqual({ id: 'claude-opus-5-6', name: 'Claude Opus 5.6', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] })
    // nothing is called the newest above a newer one
    const mark = (version: string, resolvedModel: string) => choices([{ value: 'opus', resolvedModel }], version)[0]!.latest
    expect([mark('2.1.353', 'claude-opus-5-5'), mark('2.1.354', 'claude-opus-5-5'), mark('', 'claude-opus-5-5'), mark('2.1.354', 'claude-opus-5-6')]).toEqual(['installed', 'unsure', 'unsure', 'always'])
    const now = choices([{ value: 'opus', resolvedModel: 'claude-opus-5-6' }, { value: 'opus[1m]', resolvedModel: 'claude-opus-5-6[1m]' }], '2.1.360')
    expect(now.slice(0, 3).map((m) => [m.id, m.name])).toEqual([['opus', 'Claude Opus 5.6'], ['opus[1m]', 'Claude Opus 5.6 (1M)'], ['claude-opus-5-5', 'Claude Opus 5.5']])
    expect(now.some((m) => m.outdated)).toBe(false)
  })

  it('say of Fable alone that it can be charged apart from the plan', () => {
    const found = choices([{ value: 'opus', resolvedModel: 'claude-opus-5-6' }, { value: 'fable', resolvedModel: 'claude-fable-5-1' }], '2.1.305')
    expect(found.filter((m) => m.extra).map((m) => m.name)).toEqual(['Claude Fable 5.1', 'Claude Fable 5.2', 'Claude Fable 5'])
  })

  it('are the short names alone when the program does not tell', () => {
    expect(choices([], '').map((m) => m.name)).toEqual(['Claude Opus', 'Claude Sonnet', 'Claude Haiku', 'Claude Fable'])
    expect(choices([], '').some((m) => m.latest === 'always')).toBe(false)
  })
  it('that did not tell leave the effort chosen in a conversation as it is', async () => {
    set.FAKE_CLAUDE_MODELS = 'none'
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    t.host.settings.set('chat.model', '#high')
    expect((await api().models({ provider: 'anthropic' })).map((m) => m.efforts)).toEqual([null, null, null, null])
    expect(t.host.settings.get('chat.model')).toBe('#high')
    await ai().complete({ messages: ask, model: '#high' })
    expect(lines(log).at(-1)!.args.slice(-2)).toEqual(['--effort', 'high'])
  })
})
