/** Start-with-the-computer. Electron-free so the guards are tested: a test or development run must never register itself. */
export interface LoginApi {
  isPackaged: boolean
  get(): { launchItems?: { enabled: boolean }[] }
  set(settings: { openAtLogin: boolean; enabled?: boolean; args?: string[] }): void
}

/**
 * Whether this launch keeps the window closed. Windows is told with an argument, which macOS does not take: there the
 * setting is read, and it counts only when the system itself opened the app.
 */
export function startsHidden(launch: { argv: readonly string[]; platform: NodeJS.Platform; setting(key: string): unknown; openedAtLogin(): boolean }): boolean {
  if (launch.argv.includes('--hidden')) return true
  if (launch.platform !== 'darwin') return false
  return launch.setting('desktop.openAtLogin') === true && launch.setting('desktop.startHidden') === true && launch.openedAtLogin()
}

/**
 * Call only when the person changes one of the two settings. `changed` matters because Windows lets
 * them switch the entry off in Task Manager: changing "start hidden" must not switch it on again.
 */
export function writeLoginItem(api: LoginApi, fake: boolean, open: boolean, hidden: boolean, changed: 'open' | 'hidden', platform: NodeJS.Platform = process.platform): void {
  if (!api.isPackaged || fake) return
  // macOS keeps only whether the app opens: "start hidden" is read from the setting at the next launch
  if (platform === 'darwin') {
    if (changed === 'open') api.set({ openAtLogin: open })
    return
  }
  if (changed === 'hidden' && !open) return
  const enabled = changed === 'open' || !(api.get().launchItems ?? []).some((item) => !item.enabled)
  api.set({ openAtLogin: open, enabled, args: hidden ? ['--hidden'] : [] })
}

export interface AdoptApi {
  isPackaged: boolean
  exe: string
  get(): { launchItems?: { name: string; path: string; args: string[]; scope: string; enabled: boolean }[] }
  set(settings: { openAtLogin: boolean; name: string; enabled?: boolean; args?: string[] }): void
}

/**
 * Windows files the entry under the app's id. One that starts this program under another name was written by an
 * earlier version: it is moved to the current id, as it was, so the two settings go on working on it.
 */
export function adoptLoginItem(api: AdoptApi, fake: boolean, id: string): void {
  if (!api.isPackaged || fake) return
  const items = api.get().launchItems ?? []
  const ours = items.filter((item) => item.scope === 'user' && item.path.toLowerCase() === api.exe.toLowerCase())
  let kept = ours.some((item) => item.name === id)
  for (const item of ours.filter((i) => i.name !== id)) {
    if (!kept) api.set({ openAtLogin: true, name: id, enabled: item.enabled, args: item.args })
    api.set({ openAtLogin: false, name: item.name })
    kept = true
  }
}
