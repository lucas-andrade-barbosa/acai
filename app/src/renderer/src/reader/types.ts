import type { FileText } from '@shared/contracts/chat'
export type { FileText }
export interface Limits { pages: number; chars: number; /** the most that one part of a Word file may take once unpacked */ unpacked: number }
/** Why a file has no text to give; `code` is the end of `chat.file.<code>`. */
export class FileProblem extends Error {
  constructor(readonly code: 'password' | 'scanned' | 'broken' | 'old') { super(code) }
}
