import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppError } from '@shared/contract'
import { transferContract } from '@shared/contracts/transfer'
import { providers } from '@main/modules/connectors/registry'
import { BACKOFF } from '@main/modules/connectors/service'
import type { TokenStore } from '@main/lib/oauth'
import { transferModule } from '@main/modules/transfer'
import { restoreBackup } from '@main/modules/transfer/backup'
import { ZipReader } from '@main/modules/transfer/zip'
import { setup, type World } from './harness'

let w: World
let paths: string[] = []
beforeEach(async () => { paths = []; w = await setup([transferModule({ open: async () => paths, save: async () => paths[0]! })]) })
afterEach(() => w.dispose())

const transfer = () => w.t.client(transferContract)
const hook = () => w.api.connect({ provider: 'webhook', fields: { url: 'https://exemplo.com.br/hook', name: 'CRM interno', secret: 'whsec_c2VncmVkbw==' } })
const backup = async () => { paths = [join(w.t.dir, 'b.zip')]; await transfer().backup({ audio: false }) }
const restore = async () => transfer().restore({ token: (await transfer().pickBackup())!.token })

describe('restoring a backup, and what is sent to other services', () => {
  it('never sends again what a backup caught in the queue', async () => {
    const { connectionId } = await hook()
    w.server.state.override = () => 'hang'
    const d = await w.send(connectionId, 'send')
    expect(d.status).toBe('queued')
    await backup()
    // it goes after the backup was made
    w.server.state.override = null
    w.clock.at += BACKOFF[0]!
    w.service.pump(); await w.service.idle()
    expect((await w.api.delivery({ id: d.id }))!.status).toBe('done')
    const sent = w.server.seen.length
    await restore()
    w.clock.at += BACKOFF.at(-1)!
    w.service.pump(); await w.service.idle()
    expect([w.server.seen.length, (await w.api.delivery({ id: d.id }))!.status]).toEqual([sent, 'cancelled'])
    // the connection goes on working
    expect((await w.send(connectionId, 'send')).status).toBe('done')
  })

  it('nor when the app closes before anyone is told of the restore', async () => {
    const { connectionId } = await hook()
    w.server.state.override = () => 'hang'
    const d = await w.send(connectionId, 'send')
    w.t.host.db.run("INSERT INTO deliveries (id, key, provider, connection_id, action, note_id, options, include, hash, previewed, progress, status, attempts, account, created_at, updated_at) SELECT 'halfway', 'k2', provider, connection_id, action, note_id, options, include, hash, previewed, progress, 'sending', 1, account, 1, 1 FROM deliveries")
    await backup()
    const sent = w.server.seen.length
    w.server.state.override = null
    await restoreBackup(w.t.host.ctx('test'), paths[0]!)
    w.clock.at += BACKOFF.at(-1)!
    w.service.start(); await w.service.idle()
    expect(w.server.seen).toHaveLength(sent)
    expect((await w.api.delivery({ id: d.id }))!.status).toBe('cancelled')
    expect(await w.api.delivery({ id: 'halfway' })).toMatchObject({ status: 'failed', errorCode: 'interrupted' })
  })

  it('still says what was sent, or may have been, before the backup was made', async () => {
    const { connectionId } = await w.api.connect({ provider: 'pipedrive', fields: { token: 'pd-teste' } })
    w.notes.setPeople(w.noteId, [{ name: 'Marina', email: 'marina@cliente.com.br' }, { name: 'Rafael', email: 'rafael@cliente.com.br' }])
    w.server.state.override = (r) => (r.path === '/api/v1/notes' && r.json.person_id === 8 ? { status: 429, json: {} } : null)
    const partway = await w.send(connectionId, 'note')
    const { connectionId: webhook } = await hook()
    w.server.state.override = () => 'hang'
    const lost = await w.send(webhook, 'send')
    const onItsWay = await w.send(webhook, 'send')
    expect([partway.status, lost.status]).toEqual(['queued', 'queued'])
    w.t.host.db.run(`UPDATE deliveries SET status = 'sending', unsure = 0 WHERE id = :id`, { id: onItsWay.id })
    await backup()
    await restoreBackup(w.t.host.ctx('test'), paths[0]!)
    expect(await w.api.delivery({ id: partway.id })).toMatchObject({ status: 'cancelled', errorCode: 'stopped_partway', errorMessage: 'marina@cliente.com.br' })
    expect(await w.api.delivery({ id: lost.id })).toMatchObject({ status: 'cancelled', errorCode: 'uncertain' })
    await w.api.disconnect({ connectionId: webhook })
    expect(await w.api.delivery({ id: onItsWay.id })).toMatchObject({ status: 'cancelled', errorCode: 'uncertain' })
  })

  it('brings connections without their keys, and says they have to be made again', async () => {
    const { connectionId } = await hook()
    await backup()
    const zip = ZipReader.open(paths[0]!), file = zip.read(zip.find('acai.sqlite')!)
    expect([file.includes('whsec'), file.includes('exemplo.com.br/hook')]).toEqual([false, false])
    // another computer
    w.t.host.ctx('test').secrets.delete(`connectors.${connectionId}`)
    await restore()
    expect(await w.send(connectionId, 'send')).toMatchObject({ status: 'failed', errorCode: 'auth_expired' })
    expect((await w.api.catalog()).find((p) => p.id === 'webhook')!.connections).toMatchObject([{ id: connectionId, error: 'auth_expired' }])
    expect(w.server.seen).toEqual([])
  })

  it('waits for what is on its way, and sends nothing while the database is held', async () => {
    const { connectionId } = await hook()
    await backup()
    const { token } = (await transfer().pickBackup())!
    let arrived = 0
    let refused: Promise<unknown> | undefined
    // asked while the service has the request and has not answered
    w.server.state.override = () => { arrived++; refused ??= transfer().restore({ token }).then(() => 'restored', (e: { code?: string }) => e.code); return 'hang' }
    const d = await w.send(connectionId, 'send')
    expect([await refused, d.status]).toEqual(['delivery_sending', 'queued'])
    const before = arrived
    w.server.state.override = null
    w.clock.at += BACKOFF[0]!
    const hold = w.t.host.db.hold(new Error('restoring'))
    w.service.pump(); await w.service.idle()
    expect(arrived).toBe(before)
    hold.release()
    w.service.pump(); await w.service.idle()
    expect((await w.api.delivery({ id: d.id }))!.status).toBe('done')
  })

  it('says at once that a connection brought back without its key has to be made again', async () => {
    const { connectionId } = await hook()
    await backup()
    await w.api.disconnect({ connectionId })
    await restore()
    expect((await w.api.catalog()).find((p) => p.id === 'webhook')!.connections).toMatchObject([{ id: connectionId, error: 'auth_expired' }])
    // connecting it again clears that
    await hook()
    expect((await w.api.catalog()).find((p) => p.id === 'webhook')!.connections).toMatchObject([{ id: connectionId, error: null }])
  })

  it('does not say so of a connection whose key is here', async () => {
    await hook()
    await backup()
    await restore()
    expect((await w.api.catalog()).find((p) => p.id === 'webhook')!.connections).toMatchObject([{ error: null }])
  })

  it.each([
    ['the same account', '', 'novo'],
    ['the same account with another name', "UPDATE connections SET account = 'Outro nome'", 'novo'],
    ['no account', 'DELETE FROM connections', 'velho'],
    ['another account', "UPDATE connections SET identity = 'outra'", 'velho'],
  ])('saves a token renewed meanwhile only for the same account (%s)', async (_name, change, refresh) => {
    const { db } = w.t.host, { secrets } = w.t.host.ctx('test')
    db.run("INSERT INTO connections (id, provider, identity, account, created_at) VALUES ('c1', 'salesforce', 'uma', 'Conta', 1)")
    secrets.set('connectors.token.c1', JSON.stringify({ accessToken: 'a', refreshToken: 'velho', expiresAt: 0 }))
    let hold: ReturnType<typeof db.hold> | undefined
    w.server.state.override = () => { hold = db.hold(new AppError('restoring', '')); return { json: { access_token: 'b', refresh_token: 'novo', expires_in: 3600 } } }
    // demo runs never ask for a token, so the store is asked directly
    const store = (w.service as unknown as { store(id: string, provider: unknown, credentials: Record<string, string>): TokenStore }).store('c1', providers.find((p) => p.id === 'salesforce'), { clientId: 'x' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      expect(await store.access()).toBe('b')
      if (change) hold!.write(() => db.run(change))
      hold!.release()
      vi.advanceTimersByTime(5000)
    } finally { vi.useRealTimers() }
    expect(JSON.parse(secrets.get('connectors.token.c1')!)).toMatchObject({ refreshToken: refresh })
  })
})
