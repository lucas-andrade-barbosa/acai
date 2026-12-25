import { appContract } from '@shared/contracts/app'
import { client } from './api'

const app = client(appContract)
const first = new Set<() => void>()
/** Runs `send` when the person presses the window's close button, before the window is asked to close. */
export function beforeClosing(send: () => void): void { first.add(send) }

/** What the window's own buttons do. A page may sleep from the moment its window is hidden until it is seen again, so what it still holds is sent before. */
export function windowAction(action: 'minimize' | 'maximize' | 'close'): void {
  if (action === 'close') for (const send of first) send()
  void app.window({ action })
}
