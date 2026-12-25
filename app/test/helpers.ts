import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppError, type Client, type Contract, type IpcResult } from '@shared/contract'
import { Host } from '@main/core/host'
import type { MainModule } from '@main/core/module'

/** Runs modules on a throwaway database, reached through the same validated channel the renderer uses. */
/** `fake: false` for tests that answer the network themselves and need the real code paths. */
export function testHost(modules: MainModule[], { fake = true, dir = mkdtempSync(join(tmpdir(), 'acai-test-')), resources = join(import.meta.dirname, '../resources') }: { fake?: boolean; /** what comes with the app */ resources?: string; /** the folder of a host that was stopped: the app opened again */ dir?: string } = {}) {
  const sent: { channel: string; payload: unknown }[] = []
  const host = new Host(modules, {
    dbPath: join(dir, 'test.sqlite'), fake,
    paths: { userData: dir, attachments: join(dir, 'attachments'), audio: join(dir, 'audio'), models: join(dir, 'models'), logs: join(dir, 'logs'), resources },
    cipher: { available: () => true, encrypt: (t) => Buffer.from(t).reverse(), decrypt: (b) => Buffer.from(b).reverse().toString() },
    send: (channel, payload) => { sent.push({ channel, payload: structuredClone(payload) }) },
  })
  return {
    host, dir, sent,
    client: <C extends Contract>(contract: C): Client<C> => new Proxy({} as Client<C>, {
      get: (_t, name: string) => async (input: unknown) => {
        const r: IpcResult = await host.invoke(`${contract.name}.${name}`, input)
        if (r.ok) return r.value
        throw new AppError(r.error.code, r.error.message)
      },
    }),
    async dispose() { await host.stop(); rmSync(dir, { recursive: true, force: true }) },
  }
}
