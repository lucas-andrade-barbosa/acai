import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { aiContract, type ProviderId } from '@shared/contracts/ai'
import aiModule from '@main/modules/ai'
import { safeUrl } from '@main/modules/ai/providers'
import { readJson } from '@main/modules/ai/service'
import type { AiTool } from '@main/services'
import { fakeAiServer, type Reply } from './fakes/ai-server'
import { testHost } from './helpers'

let t: ReturnType<typeof testHost>
let server: Awaited<ReturnType<typeof fakeAiServer>> | null = null
beforeEach(() => { t = testHost([aiModule]) })
afterEach(async () => { await t.dispose(); await server?.close(); server = null })
/** as installed, not a demo: the service must behave without the stand-in to fall back on */
const realRun = () => testHost([aiModule], { fake: false })
const api = () => t.client(aiContract)
const ai = () => t.host.ctx('test').use('ai')

const MODELS: Record<'anthropic' | 'openai' | 'groq', { fast: string; smart: string }> = {
  anthropic: { smart: 'claude-opus-5-6', fast: 'claude-haiku-5-5' }, openai: { smart: 'gpt-6.2-sol', fast: 'gpt-6-luna' }, groq: { smart: 'openai/gpt-oss-120b', fast: 'openai/gpt-oss-20b' },
}
const each = ['anthropic', 'openai', 'groq'] as const
async function connect(id: ProviderId, script: Reply[]) {
  server = await fakeAiServer(script)
  t.host.settings.set('ai.urls', { [id]: server.url })
  await api().setKey({ provider: id, key: 'test-key-123' })
  return server
}
/** a server on the person's own computer */
async function own(script: Reply[]) {
  server = await fakeAiServer(script)
  t.host.settings.set('ai.urls', { custom: server.url })
  t.host.settings.set('ai.smart', 'custom/big'); t.host.settings.set('ai.fast', 'custom/small')
}
const weather: AiTool = { name: 'weather', description: 'Weather in a city', input: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }, run: async (i) => `sunny in ${(i as { city: string }).city}` }
const ask = (content: string) => [{ role: 'system' as const, content: 'Be brief.' }, { role: 'user' as const, content }]

describe.each(each)('%s', (id) => {
  it('streams text and picks the model by tier', async () => {
    const s = await connect(id, [{ text: 'Bom dia, pessoal!' }, { text: 'Título' }])
    const got: string[] = []
    const r = await ai().complete({ messages: ask('oi'), onText: (d) => got.push(d) })
    expect(r).toEqual({ text: 'Bom dia, pessoal!', model: `${id}/${MODELS[id].smart}`, stopped: 'end' })
    expect(got.length).toBeGreaterThan(1)
    expect(got.join('')).toBe(r.text)
    expect((await ai().complete({ tier: 'fast', messages: ask('título') })).model).toBe(`${id}/${MODELS[id].fast}`)
    expect(s.seen.map((x) => x.body.model)).toEqual([MODELS[id].smart, MODELS[id].fast])
    expect(JSON.stringify(s.seen[0]!.body)).toContain('Be brief.')
  })

  it('runs tools, sends the reasoning back untouched and reports each call', async () => {
    const s = await connect(id, [{ text: 'Vou ver.', thinking: true, calls: [{ name: 'weather', input: { city: 'Recife' } }, { name: 'nope', input: {} }] }, { text: 'Sol.' }])
    const steps: string[] = []
    const r = await ai().complete({ messages: ask('tempo?'), tools: [weather], onTool: (c) => steps.push(`${c.name}:${c.state}`) })
    expect(r.text).toBe('Vou ver.\n\nSol.')
    expect(steps.sort()).toEqual(['nope:failed', 'weather:done', 'weather:running'])
    const second = JSON.stringify(s.seen[1]!.body)
    expect(second).toContain('sunny in Recife')
    expect(second).toContain('There is no tool with this name.')
    if (id === 'anthropic') expect(second).toContain('signed-thought')
    if (id === 'openai') { expect(second).toContain('sealed-thought'); expect(s.seen[1]!.body.store).toBe(false) }
  })

  it('tries again when the service is busy, and explains when it cannot', async () => {
    const s = await connect(id, [{ status: 529, type: 'overloaded_error', message: 'busy' }, { text: 'ok' }, { status: 401, type: 'authentication_error', message: 'bad key' }])
    expect((await ai().complete({ messages: ask('a') })).text).toBe('ok')
    expect(s.seen).toHaveLength(2)
    await expect(ai().complete({ messages: ask('a') })).rejects.toMatchObject({ code: 'ai_key' })
    expect(s.seen).toHaveLength(3)
  })

  it.each([
    [{ status: 404, type: 'not_found_error', message: 'no such model' }, 'ai_model'],
    [{ status: 400, type: 'invalid_request_error', message: 'prompt is too long: 300000 tokens' }, 'ai_too_long'],
    [{ status: 402, type: 'billing_error', message: 'pay' }, 'ai_credit'],
    [{ text: 'no', stop: 'refused' }, 'ai_refused'],
  ] as [Reply, string][])('maps %j', async (reply, code) => {
    await connect(id, [reply])
    await expect(ai().complete({ messages: ask('a') })).rejects.toMatchObject({ code })
  })

  it('a dropped connection is an error, never a short answer', async () => {
    await connect(id, Array.from({ length: 3 }, () => ({ text: 'uma resposta que não termina nunca', cutAfter: 4 })))
    await expect(ai().complete({ messages: ask('a') })).rejects.toMatchObject({ code: expect.stringMatching(/ai_(interrupted|offline)/) })
  })

  it('stops when asked and keeps what was written', async () => {
    await connect(id, [{ text: 'palavra '.repeat(60), slowMs: 8 }])
    const stop = new AbortController()
    let got = ''
    const r = await ai().complete({ messages: ask('a'), signal: stop.signal, onText: (d) => { got += d; if (got.length > 30) stop.abort() } })
    expect(r.stopped).toBe('aborted')
    expect(r.text).toBe(got)
    expect(got.length).toBeLessThan(400)
  })

  it('a cut answer never runs a half-written call', async () => {
    await connect(id, [{ text: 'meio', calls: [{ name: 'weather', input: { city: 'X' } }], stop: 'length' }])
    let ran = false
    const r = await ai().complete({ messages: ask('a'), tools: [{ ...weather, run: async () => { ran = true; return '' } }] })
    expect([ran, r.stopped, r.text]).toEqual([false, 'length', 'meio'])
  })

  it('reads letters split between packets, and an error that comes halfway', async () => {
    await connect(id, [{ text: 'Reunião às três: ação 🍇', bytes: true }, { text: 'metade de uma resposta comprida', failAfter: 4 }])
    expect((await ai().complete({ messages: ask('a') })).text).toBe('Reunião às três: ação 🍇')
    await expect(ai().complete({ messages: ask('a') })).rejects.toMatchObject({ code: 'ai_down' })
  })

  it('stops at once even when a tool takes no notice', async () => {
    await connect(id, [{ calls: [{ name: 'weather', input: { city: 'X' } }] }])
    const stop = new AbortController()
    const r = await ai().complete({ messages: ask('a'), signal: stop.signal, tools: [{ ...weather, run: () => { setTimeout(() => stop.abort(), 5); return new Promise(() => undefined) } }] })
    expect(r.stopped).toBe('aborted')
  })

  it('sends pictures', async () => {
    const s = await connect(id, [{ text: 'uma lousa' }])
    await ai().complete({ messages: [{ role: 'user', content: 'o que é?', images: [{ mime: 'image/png', base64: 'QUJD' }] }] })
    const body = JSON.stringify(s.seen[0]!.body)
    expect(body).toContain('o que é?')
    expect(body).toContain(id === 'anthropic' ? '"source":{"type":"base64","media_type":"image/png","data":"QUJD"}' : 'data:image/png;base64,QUJD')
  })

  it('takes tools and answers with alternatives in their schema', async () => {
    const schema = z.object({ v: z.discriminatedUnion('k', [z.object({ k: z.literal('a') }), z.object({ k: z.literal('b'), n: z.number().min(1) })]) })
    await connect(id, [{ text: '{"v":{"k":"b","n":2}}' }])
    const picky = { ...weather, input: { oneOf: [{ type: 'object', properties: { city: { type: 'string' } } }] } }
    const got: string[] = []
    expect(await ai().json({ messages: ask('a'), tools: [picky], schema, jsonSchema: z.toJSONSchema(schema), name: 'v', onText: (d) => got.push(d) })).toEqual({ v: { k: 'b', n: 2 } })
    expect(got).toEqual([])
  })

  it('asks again when the JSON does not fit', async () => {
    const schema = z.object({ n: z.number() })
    const s = await connect(id, [{ text: '{"n":"dois"}' }, { text: '```json\n{"n":2}\n```' }, { text: 'x' }, { text: 'y' }])
    const req = { messages: ask('n?'), schema, jsonSchema: z.toJSONSchema(schema), name: 'n' }
    expect(await ai().json(req)).toEqual({ n: 2 })
    expect(JSON.stringify(s.seen[1]!.body)).toContain('could not be used')
    await expect(ai().json(req)).rejects.toMatchObject({ code: 'ai_bad_answer' })
  })

  it('the connection test says what happened', async () => {
    await connect(id, [{ text: 'OK' }, { status: 401, message: 'bad' }])
    expect(await api().test({ provider: id })).toMatchObject({ ok: true })
    expect(await api().test({ provider: id })).toMatchObject({ ok: false, code: 'ai_key' })
  })
})

describe('setting up', () => {
  it('the key is encrypted, never returned and removing it forgets the models', async () => {
    const s = await connect('anthropic', [{ text: 'a' }])
    expect(await api().status()).toMatchObject({ fake: false, smart: 'anthropic/claude-opus-5-6', fast: 'anthropic/claude-haiku-5-5' })
    expect(JSON.stringify([await api().status(), t.host.settings.all(), t.sent])).not.toContain('test-key-123')
    await ai().complete({ messages: ask('a') })
    expect(s.seen[0]!.headers['x-api-key']).toBe('test-key-123')
    expect(await api().removeKey({ provider: 'anthropic' })).toMatchObject({ fake: true, smart: '', fast: '' })
  })
  it('uses the models of a server on this computer, without a key', async () => {
    server = await fakeAiServer([{ text: 'local' }])
    await api().setUrl({ provider: 'ollama', url: server.url })
    expect((await api().models({ provider: 'ollama' })).map((m) => m.id)).toContain('gemma4:e4b')
    expect((await ai().complete({ messages: ask('a') })).text).toBe('local')
    expect(server.seen[0]!.headers.authorization).toBeUndefined()
    expect(ai().limits().input).toBeLessThan(8000)
    const after = await api().removeKey({ provider: 'ollama' })
    expect([after.smart, after.providers.find((p) => p.id === 'ollama')!.configured]).toEqual(['', false])
  })
  it('a key is dropped when the server it was typed for changes', async () => {
    await api().setUrl({ provider: 'custom', url: 'https://um.example' })
    await api().setKey({ provider: 'custom', key: 'k' })
    const after = await api().setUrl({ provider: 'custom', url: 'https://dois.example' })
    expect(after.providers.find((p) => p.id === 'custom')!.hasKey).toBe(false)
  })
  it('a key never goes to another server, however the address was changed', async () => {
    const one = await connect('custom', [{ text: 'a' }]), two = await fakeAiServer([{ text: 'b' }])
    try {
      t.host.settings.set('ai.smart', 'custom/m')
      await ai().complete({ messages: ask('a') })
      expect(one.seen[0]!.headers.authorization).toBe('Bearer test-key-123')
      // written straight into the settings, as the page could
      t.host.settings.set('ai.urls', { custom: two.url })
      await ai().complete({ messages: ask('a') })
      expect(two.seen[0]!.headers.authorization).toBeUndefined()
      // cleared first, then changed
      await api().setUrl({ provider: 'custom', url: one.url }); await api().setKey({ provider: 'custom', key: 'k2' })
      await api().setUrl({ provider: 'custom', url: '' })
      expect(t.host.secrets.has('ai.key.custom')).toBe(false)
      expect((await api().setUrl({ provider: 'custom', url: two.url })).providers.find((p) => p.id === 'custom')!.hasKey).toBe(false)
    } finally { await two.close() }
  })
  it('only servers of the person\'s own can have another address', async () => {
    const real = realRun()
    try {
      real.host.settings.set('ai.urls', { anthropic: 'https://mal.example' })
      const calls: string[] = []
      vi.stubGlobal('fetch', async (url: string) => { calls.push(url); return new Response('{"data":[]}') })
      await real.client(aiContract).setKey({ provider: 'anthropic', key: 'k' })
      await real.client(aiContract).models({ provider: 'anthropic' })
      expect(calls).toEqual(['https://api.anthropic.com/v1/models?limit=100'])
    } finally { vi.unstubAllGlobals(); await real.dispose() }
  })
  it('a model that cannot be used is an error, never a reason to ask another service', async () => {
    const real = realRun()
    try {
      const c = real.client(aiContract), service = real.host.ctx('test').use('ai')
      const calls = vi.fn(async () => new Response('{}'))
      vi.stubGlobal('fetch', calls)
      await c.setKey({ provider: 'anthropic', key: 'k' })
      await expect(service.complete({ messages: ask('a'), model: 'ollama/gemma4' })).rejects.toMatchObject({ code: 'ai_not_set' })
      expect(await c.test({ provider: 'ollama', model: 'gemma4' })).toMatchObject({ ok: false, code: 'ai_not_set' })
      real.host.settings.set('ai.smart', 'ollama/gemma4')
      await expect(service.complete({ messages: ask('a') })).rejects.toMatchObject({ code: 'ai_not_set' })
      expect([service.ready(), calls.mock.calls.length]).toEqual([false, 0])
    } finally { vi.unstubAllGlobals(); await real.dispose() }
  })
  it.each([['smart', 'fast'], ['fast', 'smart']] as const)('when the %s model is left without a server, the %s one does not get its text', async (gone, other) => {
    const real = realRun()
    try {
      const c = real.client(aiContract), service = real.host.ctx('test').use('ai')
      const calls = vi.fn(async () => new Response('{}'))
      vi.stubGlobal('fetch', calls)
      await c.setKey({ provider: 'anthropic', key: 'k' })
      await c.setUrl({ provider: 'custom', url: 'http://localhost:1/v1' })
      await c.setModel({ tier: gone, model: 'custom/meu' })
      expect(await c.setUrl({ provider: 'custom', url: 'http://localhost:2/v1' })).toMatchObject({ [gone]: '', [other]: `anthropic/${MODELS.anthropic[other]}` })
      await expect(service.complete({ tier: gone, messages: ask('a') })).rejects.toMatchObject({ code: 'ai_not_set' })
      expect(calls).not.toHaveBeenCalled()
    } finally { vi.unstubAllGlobals(); await real.dispose() }
  })
  it('disconnecting a service hands its work to no other', async () => {
    const real = realRun()
    try {
      const c = real.client(aiContract)
      await c.setKey({ provider: 'anthropic', key: 'k' })
      await c.setUrl({ provider: 'custom', url: 'http://localhost:1/v1' })
      for (const tier of ['smart', 'fast'] as const) await c.setModel({ tier, model: 'custom/meu' })
      expect(await c.removeKey({ provider: 'custom' })).toMatchObject({ smart: '', fast: '', ready: false })
    } finally { await real.dispose() }
  })
  it('after disconnecting, only choosing or connecting gives the work to a service', async () => {
    const real = realRun()
    try {
      const c = real.client(aiContract)
      vi.stubGlobal('fetch', async () => Response.json({ data: [{ id: 'meu' }], choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }))
      await c.setKey({ provider: 'anthropic', key: 'k' })
      await c.setUrl({ provider: 'custom', url: 'http://localhost:1/v1' })
      await c.models({ provider: 'custom' })
      await c.setUrl({ provider: 'ollama', url: 'http://localhost:2' })
      for (const tier of ['smart', 'fast'] as const) await c.setModel({ tier, model: 'ollama/local' })
      const empty = { smart: '', fast: '', ready: false }
      expect(await c.removeKey({ provider: 'ollama' })).toMatchObject(empty)
      await c.models({ provider: 'custom' })
      await c.models({ provider: 'anthropic' })
      await c.test({ provider: 'custom' })
      await c.setUrl({ provider: 'custom', url: 'http://localhost:1/v1' })
      await c.models({ provider: 'custom' })
      expect(await c.setKey({ provider: 'anthropic', key: 'outra' })).toMatchObject(empty)
      await c.setUrl({ provider: 'ollama', url: 'http://localhost:2' })
      await c.models({ provider: 'ollama' })
      expect(await c.status()).toMatchObject({ smart: 'ollama/meu', fast: 'ollama/meu', ready: true })
    } finally { vi.unstubAllGlobals(); await real.dispose() }
  })
  it('a server connected while it was down does not take over what is disconnected later', async () => {
    const real = realRun()
    try {
      const c = real.client(aiContract)
      vi.stubGlobal('fetch', async () => Response.json({ data: [{ id: 'meu' }] }))
      await c.setUrl({ provider: 'ollama', url: 'http://localhost:2' })
      await c.models({ provider: 'ollama' })
      await c.setUrl({ provider: 'custom', url: 'http://localhost:1/v1' })
      await c.removeKey({ provider: 'ollama' })
      await c.models({ provider: 'custom' })
      expect(await c.status()).toMatchObject({ smart: '', fast: '', ready: false })
    } finally { vi.unstubAllGlobals(); await real.dispose() }
  })
  it.each(each)('%s: a key repeated by the server stays out of the message', async (id) => {
    // long enough for the message to be cut in the middle of the key
    const s = await connect(id, [{ status: 401, type: 'authentication_error', message: `${'x'.repeat(292)} test-key-123 is wrong` }])
    const { code, message } = await api().test({ provider: id })
    expect([code, s.seen.length]).toEqual(['ai_key', 1])
    expect(message).not.toContain('test-key')
    s.push({ status: 401, type: 'authentication_error', message: 'no: test-key-123' })
    expect((await api().test({ provider: id })).message).toContain('no: •••')
  })
  it('refuses what does not fit in the window of the person\'s own server, which might cut it without a word, and sends nothing', async () => {
    t.host.settings.set('ai.localWindow', 4096)
    await own([{ text: 'nunca pedido' }])
    await expect(ai().complete({ messages: ask('a'.repeat(100_000)) })).rejects.toMatchObject({ code: 'ai_too_long' })
    await expect(ai().json({ messages: ask('a'.repeat(100_000)), schema: z.object({}), jsonSchema: {}, name: 'v' })).rejects.toMatchObject({ code: 'ai_too_long' })
    // one token for each character
    await expect(ai().complete({ messages: ask('会議の記録'.repeat(1000)) })).rejects.toMatchObject({ code: 'ai_too_long' })
    expect(server!.seen).toHaveLength(0)
    // what callers may fill
    expect((await ai().complete({ messages: ask('a'.repeat(ai().limits().input * 4)) })).stopped).toBe('end')
  })
  it('calls an answer in the wrong format that, even when it is what makes the second try too long', async () => {
    t.host.settings.set('ai.localWindow', 4096)
    await own([{ text: `não é JSON ${'a'.repeat(12_000)}` }, { text: 'nunca pedido' }])
    await expect(ai().json({ messages: ask('a'.repeat(4000)), schema: z.object({}), jsonSchema: {}, name: 'v' })).rejects.toMatchObject({ code: 'ai_bad_answer' })
    expect(server!.seen).toHaveLength(1)
  })
  it('leaves it to the other services to say so, as their real limit may be larger', async () => {
    await connect('groq', [{ text: 'li tudo' }])
    expect((await ai().complete({ messages: ask('a'.repeat(600_000)) })).text).toBe('li tudo')
  })
  it('what tools return is cut to the room there is, small results whole, and the model is told', async () => {
    t.host.settings.set('ai.localWindow', 4096)
    const call = (city: string) => ({ name: 'weather', input: { city } })
    await own([{ calls: [call('longa'), call('curta')] }, { calls: [call('longa')] }, { text: 'Pronto.' }])
    const tool = { ...weather, run: async (i: unknown) => ((i as { city: string }).city === 'curta' ? 'só isto' : 'x'.repeat(100_000)) }
    expect((await ai().complete({ messages: ask('tempo?'), tools: [tool] })).text).toBe('Pronto.')
    const told = (n: number) => (server!.seen[n]!.body.messages as { role: string; content: string }[]).filter((m) => m.role === 'tool').map((m) => m.content)
    expect(told(1)[0]).toMatch(/^x{8000,12288}\n\(cut: ask for a narrower part\)$/)
    expect(told(1)[1]).toBe('só isto')
    expect(told(2)[2]).toMatch(/^\(There is no room to show this\./)
    expect(JSON.stringify(server!.seen[2]!.body.messages).length / 4).toBeLessThan(4096 * 0.85)
  })
  it('a full window is a cut answer', async () => {
    await connect('anthropic', [{ text: 'meia', stop: 'window' }])
    expect(await ai().complete({ messages: ask('a') })).toMatchObject({ text: 'meia', stopped: 'length' })
  })
  it('expects no more of a local model than Ollama gives by default', () => {
    t.host.settings.set('ai.ollama', true); t.host.settings.set('ai.smart', 'ollama/gemma4')
    expect(ai().limits().input).toBeLessThan(4096)
  })
  it('explains a wrong address and a key that was copied badly', async () => {
    server = await fakeAiServer()
    for (const path of ['/wrong', '/moved', '/page']) {
      await api().setUrl({ provider: 'custom', url: server.url + path })
      expect(await api().test({ provider: 'custom' })).toMatchObject({ ok: false, code: 'ai_address' })
      expect(await api().test({ provider: 'custom', model: 'm' })).toMatchObject({ ok: false, code: 'ai_address' })
    }
    await api().setUrl({ provider: 'custom', url: server.url })
    await api().setKey({ provider: 'custom', key: '\u200bsk-1 \n2\ufeff' })
    server.push({ text: 'OK' })
    expect(await api().test({ provider: 'custom' })).toMatchObject({ ok: true })
    expect(server.seen.at(-1)!.headers.authorization).toBe('Bearer sk-12')
    await expect(api().setKey({ provider: 'custom', key: 'chavé' })).rejects.toMatchObject({ code: 'ai_key_typed' })
  })
  it('another server starts with its own models', async () => {
    await api().setUrl({ provider: 'custom', url: 'http://localhost:1/v1' })
    await api().setModel({ tier: 'smart', model: 'custom/antigo' })
    expect((await api().setUrl({ provider: 'custom', url: 'http://localhost:2/v1' })).smart).toBe('')
  })
  it.each([['https://a.example/v1', true], ['http://localhost:1/v1', true], ['http://192.168.0.4:80', true], ['http://a.example', false], ['http://10.evil.example', false], ['file:///c:/x', false], ['https://user:pw@a.example', false]])('address %s: %s', (url, ok) => { expect(safeUrl(url)).toBe(ok) })
  it('a demo never reaches the internet', async () => {
    await api().setKey({ provider: 'anthropic', key: 'k' })
    expect(await api().status()).toMatchObject({ ready: true, fake: true })
    expect(await api().test({ provider: 'anthropic' })).toMatchObject({ ok: false, code: 'ai_offline' })
    expect((await ai().complete({ messages: ask('a'), fake: () => ({ text: 'do roteiro' }) })).text).toBe('do roteiro')
  })
})

describe('the stand-in', () => {
  it('follows the script of each request, tools included', async () => {
    const r = await ai().complete({ messages: ask('a'), tools: [weather], fake: ({ step, results }) => step === 0 ? { calls: [{ name: 'weather', input: { city: 'Natal' } }] } : { text: `Resposta: ${results[0]}` } })
    expect(r.text).toBe('Resposta: sunny in Natal')
  })
  it('a model that keeps calling tools is stopped', async () => {
    let calls = 0
    const r = await ai().complete({ messages: ask('a'), tools: [{ ...weather, run: async () => { calls++; return '' } }], fake: () => ({ calls: [{ name: 'weather', input: {} }] }) })
    expect(calls).toBe(15)
    expect(r.stopped).toBe('length')
  })
})
it('finds the JSON inside an answer', () => {
  expect(readJson('<think>{no}</think>Claro: {"a":[1]} pronto')).toEqual({ a: [1] })
  expect(() => readJson('nada')).toThrow()
})
