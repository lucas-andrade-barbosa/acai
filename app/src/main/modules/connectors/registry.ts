import type { Http } from '../../lib/http'
import type { Fake, Provider, ProviderModule } from './provider'

/** Every file in providers/ adds itself; nothing else needs to change. */
const found = import.meta.glob<ProviderModule | ProviderModule[]>('./providers/*.ts', { eager: true, import: 'default' })
export const modules: ProviderModule[] = Object.keys(found).sort().flatMap((k) => found[k]!)
export const providers: Provider[] = modules.map((m) => m.provider)

/** Answers every provider's requests from their stand-ins, without any network. */
export function fakeHttp(fakes: Fake[] = modules.flatMap((m) => (m.fake ? [m.fake] : []))): Http {
  return async (url, init = {}) => {
    const request = {
      method: init.method ?? 'GET', url: new URL(url), body: typeof init.body === 'string' ? init.body : '',
      headers: Object.fromEntries(new Headers(init.headers).entries()),
    }
    for (const fake of fakes) {
      const answer = fake(request)
      if (answer) {
        const status = answer.status ?? 200
        const body = status === 204 ? null : answer.text ?? JSON.stringify(answer.json ?? {})
        return new Response(body, { status, ...(answer.headers ? { headers: answer.headers } : {}) })
      }
    }
    return new Response(JSON.stringify({ message: `no stand-in for ${request.method} ${request.url.host}${request.url.pathname}` }), { status: 404 })
  }
}
