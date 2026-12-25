import { stopLinkContract } from '@shared/contracts/stoplink'
import { z } from 'zod'
import { defineModule } from '../../core/module'
import type {} from '../../services'
import { StopLinks } from './links'

/** how often the server is asked while a recording with a link runs */
const POLL_MS = 3000
/** how often links that could not be taken down are tried again */
const SWEEP_MS = 60_000
let timers: NodeJS.Timeout[] = []
let links: StopLinks | undefined

export default defineModule({
  id: 'stoplink',
  migrations: [{
    id: 'stoplink/001-open',
    sql: 'CREATE TABLE stoplink_open (token TEXT PRIMARY KEY, server TEXT NOT NULL, user_id TEXT NOT NULL, created_at INTEGER NOT NULL);',
  }],
  settings: {
    /** every recording gets a link by itself, and the notice the person copies carries it */
    'stoplink.inNotice': z.boolean().default(false),
  },
  setup(ctx) {
    const l = links = new StopLinks(ctx, (state) => ctx.broadcast(stopLinkContract, 'changed', state))
    ctx.provide('stopLink', { linkFor: (noteId) => l.linkFor(noteId) })
    ctx.handle(stopLinkContract, {
      state: () => l.state(), make: async () => ({ url: await l.make() }), answer: ({ what }) => l.answer(what),
      remove: () => l.remove(), forNotice: ({ noteId }) => l.forNotice(noteId),
    })
    ctx.bus.on('recording.started', ({ noteId }) => l.started(noteId))
    ctx.bus.on('recording.stopped', ({ noteId }) => l.stopped(noteId))
    ctx.bus.on('recording.paused', ({ noteId }) => void l.paused(noteId))
  },
  start() {
    links?.start()
    timers = [setInterval(() => void links?.poll(), POLL_MS), setInterval(() => void links?.sweep(), SWEEP_MS)]
  },
  async stop() {
    for (const t of timers) clearInterval(t)
    await links?.leave()
  },
})
