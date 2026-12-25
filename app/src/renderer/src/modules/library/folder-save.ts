import type { enhanceContract } from '@shared/contracts/enhance'
import type { notesContract } from '@shared/contracts/notes'
import type { Client } from '@shared/contract'

type Notes = Pick<Client<typeof notesContract>, 'saveFolder' | 'addToFolder'>
type Enhance = Pick<Client<typeof enhanceContract>, 'setFolderTemplate'>
type Fields = Omit<Parameters<Notes['saveFolder']>[0], 'id'>

/** Saves what the folder dialog holds, in several calls. When one fails, saving again goes on with the folder already made. */
export function folderSaver(id: string | undefined, notes: Notes, enhance: Enhance) {
  let made = id
  /** `template` is left out when the person did not change it */
  return async (fields: Fields, template?: string | null, addIds?: string[]): Promise<string> => {
    const saved = (made = (await notes.saveFolder({ ...(made ? { id: made } : {}), ...fields })).id)
    if (template !== undefined) await enhance.setFolderTemplate({ folderId: saved, templateId: template })
    if (addIds?.length) await notes.addToFolder({ ids: addIds, folderId: saved })
    return saved
  }
}
