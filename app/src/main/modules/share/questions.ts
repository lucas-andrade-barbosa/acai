import { AppError } from '@shared/contract'
import type { LinkQuestions } from '@shared/contracts/share'
import type { ServerConnection } from './connection'
import type { ShareLinks } from './links'
import * as shapes from './shapes'

/**
 * Who may ask an AI service about a shared note on its page. The choice is only on the server: nothing of it is kept here,
 * so no backup can bring one back, and it is not part of the `shareLinks` service, so nothing but the share window makes it.
 */
export class ShareQuestions {
  constructor(private server: ServerConnection, private links: ShareLinks) {}

  /**
   * The address of the link the person was shown, or null when the note has none. Refused when the note has another link by now,
   * which may be in another workspace, whose key would pay; and when the server has not confirmed the last change, or there is
   * no account to ask with.
   */
  private async path(noteId: string, linkId: string): Promise<string | null> {
    const link = await this.links.get(noteId)
    if (!link?.url) return null
    if (link.id !== linkId) throw new AppError('share_questions_moved', 'The note has another link now.')
    if (!link.confirmed || link.pendingRemoval || link.signedOut) throw new AppError('share_questions_link', 'The link is not ready.')
    return `/api/v1/shares/${encodeURIComponent(linkId)}/questions`
  }

  /** Null when there is nothing to choose: no link, no service in the workspace, or a server that does not know of questions. */
  async get({ noteId, linkId }: { noteId: string; linkId: string }): Promise<LinkQuestions | null> {
    const path = await this.path(noteId, linkId)
    if (!path) return null
    try {
      return await this.server.request('GET', path, undefined, shapes.linkQuestions)
    } catch (e) {
      // an older server has no such address, and an ended link nothing to ask about
      if (e instanceof AppError && e.code === 'server_not_found') return null
      throw e
    }
  }

  async set({ noteId, linkId, who, agreed }: { noteId: string; linkId: string; who: LinkQuestions['who']; agreed: string }): Promise<LinkQuestions | null> {
    const path = await this.path(noteId, linkId)
    // never kept for later: by then the service, or who can open the link, may be another
    if (!path) throw new AppError('share_questions_moved', 'The note has no link now.')
    return this.server.request('PUT', path, { who, agreed }, shapes.linkQuestions)
  }
}
