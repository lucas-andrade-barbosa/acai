import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

/** Stands between the app and the server, to hold an answer, lose it, or refuse the request. */
export async function between(target: () => string) {
  const control = {
    url: '',
    seen: [] as string[],
    /** the server does the work, the app never hears */
    lose: null as RegExp | null,
    /** the server never gets it */
    refuse: null as RegExp | null,
    /** the server does the work and then answers that it failed */
    fail: null as RegExp | null,
    /** the app gives up, and the server gets the request only when `deliver` is called */
    late: null as RegExp | null,
    deliver: async (): Promise<void> => { for (const send of waiting.splice(0)) await send() },
    hold: null as { match: RegExp; until: Promise<void> } | null,
    /** Holds the answers to these requests until the returned function is called. */
    gate(match: RegExp): () => void {
      let open!: () => void
      control.hold = { match, until: new Promise<void>((resolve) => { open = resolve }) }
      return () => { control.hold = null; open() }
    },
    close: async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)) },
  }
  const waiting: (() => Promise<unknown>)[] = []
  const server: Server = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const line = `${req.method} ${req.url}`
      if (control.refuse?.test(line)) return req.socket.destroy()
      const headers: Record<string, string> = {}
      for (const name of ['authorization', 'content-type'] as const) if (req.headers[name]) headers[name] = req.headers[name]
      const send = () => fetch(target() + req.url, { method: req.method!, headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) })
      if (control.late?.test(line)) { waiting.push(send); return req.socket.destroy() }
      const answer = await send()
      const text = await answer.text()
      control.seen.push(line)
      if (control.lose?.test(line)) return req.socket.destroy()
      if (control.fail?.test(line)) return res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":{"code":"internal"}}')
      if (control.hold?.match.test(line)) await control.hold.until
      res.writeHead(answer.status, { 'content-type': 'application/json' }).end(text)
    })().catch(() => req.socket.destroy())
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  control.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return control
}
