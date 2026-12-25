/** The key that opens the chat about what is on the screen, and closes it again. */
import { go, matchPath, queryOf, useRouter } from '../../core/router'

/** the page the key left to open the chat page */
let from: string | null = null
/** what had the keyboard when the panel beside a note was opened */
let focused: HTMLElement | null = null

/** What the chat page starts about, from the page the person is on. */
function addressFor(path: string): string {
  for (const kind of ['folder', 'person', 'company'] as const) {
    const id = matchPath(`/${kind}/:id`, path)?.id
    if (id) return `/chat?${kind}=${encodeURIComponent(id)}`
  }
  return '/chat'
}

export function toggleChat(): void {
  const { path, index, back } = useRouter.getState()
  const note = matchPath('/note/:id', path)
  if (note) {
    const q = queryOf(path), open = q.get('panel') === 'chat'
    if (open) q.delete('panel'); else q.set('panel', 'chat')
    q.delete('line'); q.delete('t')
    if (!open) focused = document.activeElement as HTMLElement | null
    go(`/note/${note.id}${q.size ? `?${q}` : ''}`, { replace: true })
    // back to the word being written, once the panel is gone
    if (open) { const to = focused; focused = null; if (to?.isConnected) setTimeout(() => to.focus(), 0) }
    return
  }
  if (path.split('?')[0]!.startsWith('/chat')) {
    if (from !== null) go(from); else if (index > 0) back(); else go('/')
    from = null
    return
  }
  from = path
  go(addressFor(path))
}
// a chat page reached any other way is not one the key opened
useRouter.subscribe(({ path }) => { if (!path.startsWith('/chat')) from = null })
