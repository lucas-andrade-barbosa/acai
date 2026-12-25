import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { defineModule } from '@main/core/module'
import { testHost } from './helpers'

const shown = vi.hoisted(() => [] as { title: string; silent?: boolean }[])
vi.mock('@main/core/window', () => ({ quiet: false }))
vi.mock('electron', () => ({
  app: { getLocale: () => 'pt-BR' },
  Notification: class { static isSupported() { return true } constructor(private o: { title: string; silent?: boolean }) {} on() {} show() { shown.push(this.o) } close() {} },
}))
import calls from '@main/modules/calls'

let t: ReturnType<typeof testHost>
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 2, 10, 14) })
  shown.length = 0
  t = testHost([
    defineModule({ id: 'recording', settings: { 'recording.enabled': z.boolean().default(true), 'recording.silence': z.number().default(10) }, setup() {} }),
    defineModule({ id: 'notifications', settings: { 'notifications.quiet': z.boolean().default(false), 'notifications.quietFrom': z.string().default('13:00'), 'notifications.quietTo': z.string().default('15:00') }, setup() {} }),
    calls,
  ])
  await t.host.start()
})
afterEach(async () => { await t.dispose(); vi.useRealTimers() })

it('the notification about silence makes no sound in the quiet hours, and does at other times', () => {
  const ask = () => t.host.bus.emit('recording.silent', { noteId: 'n', asking: true, ends: true })
  ask()
  t.host.settings.set('notifications.quiet', true)
  ask()
  expect(shown.map((n) => [n.title, n.silent])).toEqual([['Ainda está gravando', false], ['Ainda está gravando', true]])
})
