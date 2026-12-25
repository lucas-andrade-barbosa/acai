import { MOST_NOTES } from '@shared/contracts/chat'
import type { ChatScope } from '@shared/types'
import { go, queryOf, useRouter } from '../../core/router'

/** `/chat?folder=<id>`, `?person=<id>`, `?company=<id>`, `?note=<id>` or `?notes=<id>,<id>` start a conversation about it. */
export function scopeOf(path: string): ChatScope {
  const q = queryOf(path)
  const folderId = q.get('folder'), personId = q.get('person'), companyId = q.get('company'), noteId = q.get('note'), noteIds = (q.get('notes') ?? '').split(',').filter(Boolean).slice(0, MOST_NOTES)
  return folderId ? { kind: 'folder', folderId } : personId ? { kind: 'person', personId } : companyId ? { kind: 'company', companyId } : noteId ? { kind: 'note', noteId } : noteIds.length ? { kind: 'notes', noteIds } : { kind: 'all' }
}
export function addressOf(s: ChatScope): string {
  switch (s.kind) {
    case 'folder': return `/chat?folder=${s.folderId}`
    case 'person': return `/chat?person=${s.personId}`
    case 'company': return `/chat?company=${s.companyId}`
    case 'note': return `/chat?note=${s.noteId}`
    case 'notes': return `/chat?notes=${s.noteIds.join()}`
    default: return '/chat'
  }
}
/** What a new conversation is about. The address is the only place it is kept, so one that changes while the page is open counts at once. */
export function useAddressScope(): [ChatScope, (s: ChatScope) => void] {
  const path = useRouter((s) => s.path)
  return [scopeOf(path), (s) => go(addressOf(s), { replace: true })]
}
