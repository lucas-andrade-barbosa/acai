/** What can be put back on the clipboard afterwards: plain text, HTML and a picture, by MIME type. */
export type ClipboardSnapshot = Record<string, unknown>

export interface ClipboardPort {
  save(): Promise<ClipboardSnapshot>
  /** an empty snapshot clears the clipboard */
  restore(snapshot: ClipboardSnapshot): Promise<void>
  readText(): Promise<string>
  writeText(text: string): Promise<void>
}

export type PasteProblem = 'elevated' | 'password' | 'keys_held' | 'moved' | 'changed' | 'no_keys' | 'failed'
  // macOS: the app may not type into other programs, not through System Events, or the person is still being asked
  | 'not_allowed' | 'no_automation' | 'asking'
export class PasteError extends Error {
  constructor(readonly problem: PasteProblem) { super(`paste failed: ${problem}`); this.name = 'PasteError' }
}

/** `unchecked`: the field may have been one for a password; `unsure`: the system may have dropped the keys, so the text stays copied */
export type PasteResult = { pasted: true; unchecked?: true; unsure?: true } | { pasted: false; problem: PasteProblem }

/** what is known of a paste whose keys went out */
export type Sent = void | 'unchecked' | 'unsure'

/** how long the program in front gets to read the clipboard before the old content comes back */
export const RESTORE_AFTER_MS = 800

/**
 * Types `text` into the program in front by way of the clipboard. When the paste keystroke cannot be sent the text
 * stays on the clipboard, so nothing is lost; otherwise what the person had copied comes back shortly afterwards. The
 * answer comes as soon as the keys are sent, so the next dictation does not wait for the clipboard.
 */
export function paster(
  clipboard: ClipboardPort, sendPaste: (target: string | null, mark: string | null) => Promise<Sent>, wait: (ms: number) => Promise<void>,
  mark: () => Promise<string | null> = () => Promise.resolve(null),
) {
  /** programs and the system may rewrite line endings, which is not the person copying something else */
  const lines = (s: string | null): string | null => s?.replace(/\r\n?/g, '\n') ?? null
  const untouched = async (text: string, mine: string | null): Promise<boolean> =>
    (mine !== null && (await mark()) === mine) || lines(await clipboard.readText().catch(() => null)) === lines(text)
  /** settles when the latest paste is over, clipboard included */
  let queue: Promise<unknown> = Promise.resolve()
  const run = async (text: string, target: string | null, answer: (result: PasteResult) => void): Promise<void> => {
    for (let again = false; ; again = true) {
      // what was there may be unreadable (files, another program's own format); that must not stop the dictation
      const before = await clipboard.save().catch((): ClipboardSnapshot | null => null)
      await clipboard.writeText(text)
      const mine = await mark()
      let sent: Sent
      try { sent = await sendPaste(target, mine) } catch (e) {
        const problem = e instanceof PasteError ? e.problem : 'failed'
        // the person copied something while the keys were still down: that is now what to give back, so once more
        if (problem === 'changed' && !again) continue
        return answer({ pasted: false, problem })
      }
      if (sent === 'unsure') return answer({ pasted: true, unsure: true })
      answer(sent === 'unchecked' ? { pasted: true, unchecked: true } : { pasted: true })
      await wait(RESTORE_AFTER_MS)
      // unless the person has copied something else in the meantime
      if (before && (await untouched(text, mine))) await clipboard.restore(before).catch(() => {})
      return
    }
  }
  /** one at a time: a second paste must not save the first one's text as the person's clipboard */
  return (text: string, target: string | null = null): Promise<PasteResult> => new Promise((resolve, reject) => {
    queue = queue.then(() => run(text, target, resolve)).catch(reject)
  })
}
