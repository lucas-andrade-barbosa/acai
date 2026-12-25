import { aiContract } from '@shared/contracts/ai'
import { enhanceContract, type EnhanceState } from '@shared/contracts/enhance'
import { notesContract } from '@shared/contracts/notes'
import type { Template } from '@shared/types'
import { client, useEvent } from '../../core/api'
import { useQuery, type Query } from '../../core/query'
import { toastError } from '../../ui'

export const enhance = client(enhanceContract)

export function useEnhance(noteId: string): EnhanceState | undefined {
  const q = useQuery(`enhance:${noteId}`, () => enhance.state({ noteId }))
  useEvent(enhanceContract, 'changed', (e) => { if (e.noteId === noteId) q.reload() })
  // typing or a new transcript line can be the first thing there is to work from
  useEvent(notesContract, 'changed', ({ ids }) => { if (ids.includes(noteId)) q.reload() })
  // the folders, the usual template and the templates themselves decide what a note not written yet will get
  useEvent(enhanceContract, 'templatesChanged', q.reload)
  useEvent(notesContract, 'foldersChanged', q.reload)
  return q.data
}
export function useTemplates(): Query<Template[]> {
  const q = useQuery('templates', () => enhance.templates())
  useEvent(enhanceContract, 'templatesChanged', q.reload)
  return q
}
export function useAiReady(): boolean {
  const q = useQuery('ai-ready', () => client(aiContract).status())
  useEvent(aiContract, 'changed', q.reload)
  return q.data?.ready ?? true
}
export const write = (noteId: string, options: { templateId?: string | null; instructions?: string; language?: string | null; again?: boolean } = {}): void => { enhance.run({ noteId, ...options }).catch(toastError) }
