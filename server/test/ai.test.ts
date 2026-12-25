import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AiError, ask, type Service, type Target } from '../src/ai.ts'
import { loadConfig } from '../src/config.ts'
import { seal, unseal } from '../src/seal.ts'
import { fakeAi, type FakeAi } from './fake-ai.ts'

let ai: FakeAi
beforeEach(async () => { ai = await fakeAi() })
afterEach(() => ai.close())
const to = (service: Service, model = 'some-model', key: string | null = 'key-123'): Target => ({ service, url: service === 'anthropic' ? ai.url.replace(/\/v1$/, '') : ai.url, model, key })
const fails = async (service: Service, wait?: number) => {
  const e: unknown = await ask(to(service), 'rules', 'question', wait).then(() => null, (x: unknown) => x)
  expect(e).toBeInstanceOf(AiError)
  return [(e as AiError).code, (e as AiError).billed]
}

describe('asking a service', () => {
  it('speaks to each one in its own shape, with the key where it belongs', async () => {
    ai.say({ text: 'Sim.' })
    for (const [service, path] of [['anthropic', '/v1/messages'], ['openai', '/v1/responses'], ['openrouter', '/v1/chat/completions'], ['groq', '/v1/chat/completions'], ['own', '/v1/chat/completions']] as const) {
      expect(await ask(to(service), 'rules', 'question')).toEqual({ text: 'Sim.', cut: false })
      const at = ai.seen.at(-1)!
      expect(at.path).toBe(path)
      expect(service === 'anthropic' ? at.headers['x-api-key'] : at.headers.authorization).toBe(service === 'anthropic' ? 'key-123' : 'Bearer key-123')
      expect(at.raw).toContain('rules')
      expect(at.raw).toContain('question')
      expect(at.body.tools).toBeUndefined()
    }
    expect(ai.seen[0]!.headers).toMatchObject({ 'anthropic-version': '2026-10-21' })
    expect(ai.seen[0]!.headers.authorization).toBeUndefined()
    expect(ai.seen[1]!.body.store).toBe(false)
  })
  it('sends no empty key to a server that needs none', async () => {
    await ask(to('own', 'm', null), 'rules', 'question')
    expect(ai.seen[0]!.headers.authorization).toBeUndefined()
  })
  it('tells an answer that was cut from a refused one', async () => {
    for (const service of ['anthropic', 'openai', 'groq'] as const) {
      ai.say({ text: 'half', stop: 'length' })
      expect(await ask(to(service), 'r', 'q')).toEqual({ text: 'half', cut: true })
      ai.say({ text: '', stop: 'refused' })
      expect(await fails(service)).toEqual(['refused', true])
    }
  })
  it('leaves out reasoning written into the answer', async () => {
    for (const text of ['<think>hm</think>Sim.', 'hm</think>Sim.']) { ai.say({ text }); expect((await ask(to('own'), 'r', 'q')).text).toBe('Sim.') }
    ai.say({ text: '<think>never ends' })
    expect(await fails('own')).toEqual(['down', true])
  })
  it('names what went wrong without repeating what the service said', async () => {
    const cases = [
      [{ status: 401 }, 'key'], [{ status: 403 }, 'key'], [{ status: 402 }, 'credit'], [{ status: 429, error: { message: 'x', code: 'insufficient_quota' } }, 'credit'], [{ status: 429 }, 'busy'], [{ status: 529 }, 'busy'],
      [{ status: 404, error: { message: 'model not found' } }, 'model'], [{ status: 404 }, 'address'], [{ status: 400, error: { message: 'maximum context length' } }, 'too_long'], [{ status: 400 }, 'request'], [{ status: 500 }, 'down'],
    ] as const
    for (const [say, code] of cases) { ai.say(say); expect(await fails('own')).toEqual([code, false]) }
    // a gateway that answers 200 with the failure inside
    ai.say({ error: { message: 'key-123 is wrong', code: 401 } })
    expect(await fails('openrouter')).toEqual(['key', false])
  })
  it('counts what the service may have worked on, once the request went out', async () => {
    for (const [say, code] of [
      [{ status: 504 }, 'down'], [{ status: 502 }, 'down'], [{ page: true }, 'address'], [{ cut: 'before' }, 'address'], [{ cut: 'within' }, 'address'], [{ text: 'x'.repeat(600_000) }, 'address'],
    ] as const) { ai.say(say); expect([say, ...await fails('own')]).toEqual([say, code, true]) }
  })
  it('does not count what never reached it', async () => {
    await ai.close()
    expect(await fails('own')).toEqual(['address', false])
    ai = await fakeAi()
  })
  it('does not follow an address that sends elsewhere', async () => {
    const other = await fakeAi()
    ai.say({ location: `${other.url}/chat/completions` })
    expect(await fails('own')).toEqual(['address', false])
    expect(other.seen).toEqual([])
    await other.close()
  })
  it('gives up in time, and counts it as possibly charged', async () => {
    ai.say({ hang: true })
    expect(await fails('own', 200)).toEqual(['slow', true])
  })
})

describe('sealed text', () => {
  const secret = 'a'.repeat(40)
  it('opens only with the same secret, for the same place, unchanged', () => {
    const sealed = seal(secret, 'here', 'chave ção')
    expect(sealed).not.toContain('chave')
    expect(unseal(secret, 'here', sealed)).toBe('chave ção')
    expect(seal(secret, 'here', 'chave ção')).not.toBe(sealed)
    const bent = sealed.slice(0, -2) + (sealed.endsWith('AA') ? 'BB' : 'AA')
    for (const [s, place, text] of [['b'.repeat(40), 'here', sealed], [secret, 'there', sealed], [secret, 'here', bent], [secret, 'here', 'v1.a.b'], [secret, 'here', '']] as const) expect(unseal(s, place, text)).toBeNull()
  })
})

describe('settings of the operator', () => {
  it('refuses a short secret and says how to make one', () => {
    expect(loadConfig({}).secret).toBeNull()
    expect(() => loadConfig({ ACAI_SECRET: 'short' })).toThrow(/openssl rand/)
  })
  it('takes only https, or http inside the network', () => {
    expect(loadConfig({}).aiAddresses).toEqual([])
    expect(loadConfig({ ACAI_AI_ADDRESSES: 'https://ai.example.org/v1/, http://ollama:11434/v1,http://10.0.0.5:8000/v1,http://localhost:1/v1' }).aiAddresses)
      .toEqual(['https://ai.example.org/v1', 'http://ollama:11434/v1', 'http://10.0.0.5:8000/v1', 'http://localhost:1/v1'])
    for (const bad of ['http://ai.example.org/v1', 'http://8.8.8.8/v1', 'http://10.example.org/v1', 'ftp://x/v1', 'nonsense', 'https://me:pass@ai.example.org/v1', 'https://ai.example.org/v1?key=1']) expect(() => loadConfig({ ACAI_AI_ADDRESSES: bad }), bad).toThrow(/ACAI_AI_ADDRESSES/)
  })
})
