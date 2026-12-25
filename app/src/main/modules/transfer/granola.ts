/**
 * Reading the person's own notes through Granola's public API, with the key they made there, and nothing else.
 * https://docs.granola.ai/introduction
 * https://docs.granola.ai/api-reference/list-notes, get-note, get-transcript, list-folders
 */
import { z } from 'zod'
import { AppError } from '@shared/contract'
import { readText, type Http } from '../../lib/http'

const BASE = 'https://public-api.granola.ai/v1'
/** the service allows 5 requests a second, 25 in any 5 */
const GAP = 250
/** waits before asking again after "too many requests" */
const WAITS = [5_000, 15_000, 45_000]
/** pages of 30: far beyond what one person writes */
const MAX_PAGES = 200

const text = z.string().nullish()
const user = z.object({ name: text, email: text })
const folder = z.object({ id: z.string(), name: z.string(), parent_folder_id: text })
const line = z.object({
  text: z.string(), start_time: text, end_time: text,
  speaker: z.object({ source: text, attribution: text, diarization_label: text, name: text }).nullish(),
})
const summary = z.object({ id: z.string(), title: text, owner: user.nullish(), created_at: z.string() })
const note = summary.extend({
  attendees: z.array(user).nullish(),
  calendar_event: z.object({ invitees: z.array(user).nullish(), scheduled_start_time: text }).nullish(),
  folder_membership: z.array(folder).nullish(),
  summary_text: text, summary_markdown: text, private_notes_text: text, private_notes_markdown: text,
  transcript: z.array(line).nullish(),
})
export type RemoteSummary = z.output<typeof summary>
export type RemoteNote = z.output<typeof note>
export type RemoteLine = z.output<typeof line>

export class Granola {
  private last = 0
  constructor(private http: Http, private key: string, private wait: (ms: number) => Promise<unknown>, private signal: AbortSignal = new AbortController().signal) {}

  private stopped(): void { if (this.signal.aborted) throw new AppError('granola_stopped', 'Stopped.') }
  /** A wait that "Stop" cuts short: the service may have asked for close to a minute of them. */
  private async pause(ms: number): Promise<void> {
    this.stopped()
    let done = (): void => {}
    const cut = new Promise<void>((resolve) => {
      this.signal.addEventListener('abort', () => resolve(), { once: true })
      done = resolve
    })
    await Promise.race([this.wait(ms), cut])
    done()
    this.stopped()
  }

  private async get<T>(schema: z.ZodType<T>, path: string, params: Record<string, string> = {}): Promise<T> {
    const query = new URLSearchParams(params).toString()
    for (let attempt = 0; ; attempt++) {
      await this.pause(Math.max(0, this.last + GAP - Date.now()))
      this.last = Date.now()
      let res: Response
      try {
        // a redirect is not followed: it would carry the key somewhere else
        res = await this.http(`${BASE}${path}${query ? `?${query}` : ''}`, {
          headers: { authorization: `Bearer ${this.key}`, accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.any([this.signal, AbortSignal.timeout(30_000)]),
        })
      } catch {
        this.stopped()
        throw new AppError('granola_unreachable', 'Granola did not answer.')
      }
      if (res.status === 429 && attempt < WAITS.length) { await this.pause(WAITS[attempt]!); continue }
      if (res.status === 401) throw new AppError('granola_bad_key', 'Granola does not accept this key.')
      if (res.status === 403) throw new AppError('granola_forbidden', 'This key is not allowed to read this.')
      if (res.status === 404) throw new AppError('granola_not_found', 'Granola no longer gives this note.')
      if (res.status === 413) throw new AppError('granola_too_large', 'The transcript does not come in one answer.')
      if (res.status === 429) throw new AppError('granola_busy', 'Granola asked to slow down.')
      if (!res.ok) throw new AppError('granola_unreachable', `Granola answered ${res.status}.`)
      try { return schema.parse(JSON.parse(await readText(res, 50_000_000))) } catch {
        this.stopped()
        throw new AppError('granola_bad_answer', 'The answer could not be read.')
      }
    }
  }

  private async pages<T>(path: string, field: string, item: z.ZodType<T>, params: Record<string, string>): Promise<{ items: T[]; more: boolean }> {
    const page = z.object({ [field]: z.array(item), hasMore: z.boolean(), cursor: z.string().nullish() })
    const items: T[] = []
    let cursor = ''
    for (let i = 0; i < MAX_PAGES; i++) {
      const got = await this.get(page, path, { ...params, ...(cursor ? { cursor } : {}) }) as { hasMore: boolean; cursor?: string | null } & Record<string, unknown>
      items.push(...(got[field] as T[]))
      if (!got.hasMore || !got.cursor) return { items, more: false }
      cursor = got.cursor
    }
    return { items, more: true }
  }

  /** The notes the key can read, newest first, or those created before a time. Granola lists only those that have a summary. */
  list(before?: string): Promise<{ items: RemoteSummary[]; more: boolean }> {
    return this.pages('/notes', 'notes', summary, { page_size: '30', ...(before ? { created_before: before } : {}) })
  }

  /** Whether the service still answers: tells a note it cannot give from a service that is down or closed to this key. */
  answers(): Promise<boolean> {
    return this.get(z.object({ notes: z.array(z.unknown()) }), '/notes', { page_size: '1' }).then(() => true, () => false)
  }

  /** Where each folder is, from the top one down. */
  async folders(): Promise<Map<string, string[]>> {
    const byId = new Map((await this.pages('/folders', 'folders', folder, { page_size: '30' })).items.map((f) => [f.id, f]))
    const path = (id: string, seen: Set<string>): string[] => {
      const f = byId.get(id)
      if (!f || seen.has(id)) return []
      seen.add(id)
      return [...(f.parent_folder_id ? path(f.parent_folder_id, seen) : []), f.name]
    }
    return new Map([...byId.keys()].map((id) => [id, path(id, new Set())]))
  }

  async note(id: string): Promise<RemoteNote> {
    const at = `/notes/${encodeURIComponent(id)}`
    try { return await this.get(note, at, { include: 'transcript' }) } catch (e) {
      if (!(e instanceof AppError) || e.code !== 'granola_too_large') throw e
      const whole = await this.get(note, at)
      const transcript = await this.pages(`${at}/transcript`, 'transcript', line, { page_size: '100' })
      if (transcript.more) throw e
      return { ...whole, transcript: transcript.items }
    }
  }
}
