import { linksContract } from '@shared/contracts/links'
import { defineModule, type Ctx, type MainModule, type Services } from '../../core/module'
import { linkArgs, parseLink, type Link } from './parse'
import { strings } from './strings'

/** Everything that needs Electron, so the module can run in tests. */
export interface LinkPorts {
  /** the arguments of this launch */
  argv: readonly string[]
  /** every link handed to the running app from now on, and those that arrived before this was called */
  onLink(fn: (raw: string) => void): void
  /** asks the person; false when they cancel or nobody can answer */
  confirm(options: { title: string; detail: string; confirm: string; cancel: string }): Promise<boolean>
  /** makes the system open `acai://` with this app */
  register(): void
  packaged: boolean
  now(): number
}

const SAME_WITHIN_MS = 2000
const MAX_WAITING = 5
/** after a "no", links ask nothing for a while: a page can send one every two seconds */
const AFTER_NO_MS = 30_000

export function linksModule(createPorts: (ctx: Ctx) => LinkPorts): MainModule {
  let begin = (): void => {}
  return defineModule({
    id: 'links',
    setup(ctx) {
      const ports = createPorts(ctx)
      const seen = new Map<string, number>()
      /** links that arrived before the window could be told where to go */
      let waiting: Link[] | null = []
      let asking = false
      let saidNoAt = -Infinity

      const maybe = <K extends keyof Services>(name: K): Services[K] | null => { try { return ctx.use(name) } catch { return null } }
      const locked = (): boolean => (maybe('privacy' as keyof Services) as { locked(): boolean } | null)?.locked() ?? false

      /** A link can come from any page, so what would create something is done only after the person agrees. */
      const ask = async (kind: 'record' | 'new', then: () => unknown): Promise<void> => {
        const desktop = ctx.use('desktop')
        desktop.show()
        if (asking || ports.now() - saidNoAt < AFTER_NO_MS) return
        asking = true
        try {
          const { title, detail, confirm, cancel } = strings(desktop.lang())[kind]
          if (!(await ports.confirm({ title, detail, confirm, cancel }))) { saidNoAt = ports.now(); return }
          // the app may have locked while the question was open
          if (!locked()) await then()
        } finally { asking = false }
      }

      const act = (link: Link): void | Promise<void> => {
        const desktop = ctx.use('desktop')
        // behind the lock screen a link may move the page, never create or record anything
        if (locked() && (link.kind === 'new' || link.kind === 'record')) { ctx.log.info('link held back: app is locked', { kind: link.kind }); return desktop.show() }
        switch (link.kind) {
          case 'home': return desktop.show('/')
          // nothing from the link goes into the note
          case 'new': return ask('new', () => desktop.newNote())
          case 'record': return desktop.recordingState() === 'idle' ? ask('record', () => desktop.record()) : desktop.show()
          case 'settings': return desktop.show(`/settings/${link.page}`)
          case 'note': {
            const found = ctx.db.get('SELECT 1 FROM notes WHERE id = :id', { id: link.id })
            if (!found) ctx.log.warn('link to a note that does not exist')
            return desktop.show(found ? `/note/${link.id}` : undefined)
          }
        }
      }
      const run = (link: Link): void => {
        void Promise.resolve().then(() => act(link)).catch((e) => ctx.log.error('link failed', { kind: link.kind, error: (e as Error).name }))
      }

      const receive = (raw: string): void => {
        const link = parseLink(raw)
        // the text of a refused link is never written anywhere: it is someone else's input
        if (!link) return ctx.log.warn('link ignored')
        const key = JSON.stringify(link)
        const now = ports.now()
        for (const [k, at] of seen) if (now - at >= SAME_WITHIN_MS) seen.delete(k)
        if (seen.has(key)) return
        seen.set(key, now)
        ctx.log.info('link received', { kind: link.kind })
        if (waiting) { if (waiting.length < MAX_WAITING) waiting.push(link) } else run(link)
      }

      ctx.handle(linksContract, {
        ready: () => {
          const queued = waiting ?? []
          waiting = null
          queued.forEach(run)
        },
      })

      begin = () => {
        // only the installed app may register itself with the system
        if (ports.packaged && !ctx.fake) ports.register()
        ports.onLink(receive)
        linkArgs(ports.argv).slice(0, 1).forEach(receive)
      }
    },
    start() { begin() },
  })
}
