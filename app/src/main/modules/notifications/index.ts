import { join } from 'node:path'
import { app, Notification, powerMonitor, shell } from 'electron'
import type { Ctx } from '../../core/module'
import { mainWindow, quiet } from '../../core/window'
import { keeper } from './keep'
import { notificationsModule, type NotificationPorts } from './notifications'

function electronPorts(ctx: Ctx): NotificationPorts {
  const alive = keeper<Notification>()
  return {
    show(notice) {
      // a test run puts nothing on the person's screen
      if (quiet || !Notification.isSupported()) return false
      const n = new Notification({ title: notice.title, body: notice.body, silent: notice.silent ?? false, icon: join(ctx.paths.resources, 'icons', 'icon.png'), actions: notice.actions.map((a) => ({ type: 'button', text: a.label })) })
      n.on('click', () => { notice.click(); alive.used(n) })
      n.on('action', (e) => { notice.actions[e.actionIndex]?.run(); alive.used(n) })
      n.on('close', (e) => alive.closed(n, e.reason))
      alive.add(n)
      n.show()
      return true
    },
    openUrl: (url) => { void shell.openExternal(url) },
    screenLocked: () => powerMonitor.getSystemIdleState(1) === 'locked',
    inFront: () => mainWindow()?.isFocused() ?? false,
    locale: () => app.getLocale(),
    now: () => Date.now(),
  }
}

export default notificationsModule(electronPorts)
