import { app, BrowserWindow, clipboard, ClipboardItem, shell } from 'electron'
import { z } from 'zod'
import { AppError } from '@shared/contract'
import { appContract } from '@shared/contracts/app'
import { defineModule } from '../../core/module'
import { applyTheme, type Theme } from '../../core/window'

export default defineModule({
  id: 'app',
  settings: {
    'app.theme': z.enum(['system', 'light', 'dark']).default('dark'),
    'app.language': z.enum(['system', 'pt-BR', 'en']).default('system'),
    'app.sidebarOpen': z.boolean().default(true),
    'app.sidebarWidth': z.number().min(160).max(360).default(192),
  },
  setup(ctx) {
    ctx.bus.on('setting.changed', (change) => {
      if (change.key === 'app.theme') applyTheme(change.value as Theme)
      ctx.broadcast(appContract, 'settingChanged', change)
    })
    ctx.handle(appContract, {
      info: () => ({ version: app.getVersion(), platform: process.platform, fake: ctx.fake, locale: app.getLocale(), userData: ctx.paths.userData }),
      settings: () => ctx.settings.all(),
      weakKeys: () => ctx.secrets.weak(),
      setSetting: ({ key, value }) => ctx.settings.set(key, value),
      openExternal: async ({ url }) => {
        const parsed = URL.canParse(url) ? new URL(url) : null
        if (!parsed || !['https:', 'http:', 'mailto:'].includes(parsed.protocol)) throw new AppError('bad_link', 'This link cannot be opened.')
        await shell.openExternal(parsed.href)
      },
      copy: ({ text, html }) => html ? clipboard.write([new ClipboardItem({ 'text/plain': text, 'text/html': html })]) : clipboard.writeText(text),
      window: ({ action }, { senderId }) => {
        const win = BrowserWindow.getAllWindows().find((w) => w.webContents.id === senderId)
        if (!win) return
        if (action === 'minimize') win.minimize()
        else if (action === 'close') win.close()
        else if (win.isMaximized()) win.unmaximize()
        else win.maximize()
      },
    })
  },
})
