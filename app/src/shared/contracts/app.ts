import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'

export interface AppInfo { version: string; platform: string; fake: boolean; locale: string; userData: string }

export const appContract = defineContract('app', {
  info: method(noInput).returns<AppInfo>(),
  settings: method(noInput).returns<Record<string, unknown>>(),
  /** Linux without a key store: kept keys can be read by anyone with this account's files */
  weakKeys: method(noInput).returns<boolean>(),
  setSetting: method(z.object({ key: z.string(), value: z.unknown() })).returns<void>(),
  /** opens an http(s) or mailto link in the person's browser */
  openExternal: method(z.object({ url: z.string() })).returns<void>(),
  copy: method(z.object({ text: z.string(), html: z.string().optional() })).returns<void>(),
  window: method(z.object({ action: z.enum(['minimize', 'maximize', 'close']) })).returns<void>(),
}, {} as {
  settingChanged: { key: string; value: unknown }
  /** main asks the renderer to go somewhere (tray, notification, deep link) */
  navigate: { path: string }
})
