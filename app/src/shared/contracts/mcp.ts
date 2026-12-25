import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'
import type { Id } from '../types'
import type { ApiStatus } from './api'

export interface McpStatus extends Pick<ApiStatus, 'running' | 'url' | 'error'> {
  /** ready to paste into an assistant's settings, with a placeholder where the key goes, if it carries one */
  setups: { id: Setup; text: string }[]
}
/** `command` asks for the key when it runs; `commandWithKey` leaves it in the terminal's history */
export const SETUPS = ['program', 'address', 'command', 'commandWithKey', 'codex'] as const
export type Setup = (typeof SETUPS)[number]

/** An assistant the person let in. It reads; changing notes is a permission of its own. */
export interface McpProgram { id: Id; name: string; writes: boolean; lastAt: number | null }

export const MCP_TOOLS = [
  'find_notes', 'read_note', 'read_transcript', 'list_folders', 'list_tasks', 'read_profile',
  'rename_note', 'add_to_notes', 'replace_notes', 'replace_summary', 'write_summary_again', 'put_in_folder', 'take_out_of_folder', 'create_folder', 'create_note',
] as const
export type McpTool = (typeof MCP_TOOLS)[number]
/** One thing a program asked for. `words` is what it looked for, or the name of the folder or note it made; `folder` is a name, empty when the folder is gone. */
export interface McpCall {
  tool: McpTool; note: { id: Id; title: string } | null; words: string
  filters: { person?: string; from?: string; to?: string; folder?: string }
  /** `refused`: it had no right to */
  outcome: 'done' | 'failed' | 'refused'
}
/** What came together, which is mostly one thing. */
export interface McpRequest { id: number; program: string; at: number; calls: McpCall[] }

/** One thing an assistant changed. What it replaced is kept, so it can be put back, and then put back again. */
export interface McpChange {
  id: Id; /** null for a `folder` it made, of which `title` is the name */ noteId: Id | null; title: string; program: string
  /** `note`: one it made, which goes to the trash and back */
  what: 'title' | 'own' | 'ai' | 'folders' | 'folder' | 'note'; at: number; undone: boolean
  /** what is kept is how the person left it, not another change by a program */
  yours: boolean
}

const byId = z.object({ id: z.string().min(1).max(100) })
/** The switch is a setting (`api.assistants`); the port is the local API's (`api.port`). */
export const mcpContract = defineContract('mcp', {
  status: method(noInput).returns<McpStatus>(),
  programs: method(noInput).returns<McpProgram[]>(),
  add: method(z.object({ name: z.string().trim().min(1).max(60) })).returns<McpProgram>(),
  allowWrites: method(byId.extend({ writes: z.boolean() })).returns<void>(),
  /** its key stops working at once */
  remove: method(byId).returns<void>(),
  /** main writes to the clipboard, so a key never comes into the window */
  copy: method(byId.extend({ what: z.enum([...SETUPS, 'key']) })).returns<void>(),
  requests: method(noInput).returns<McpRequest[]>(),
  forgetRequests: method(noInput).returns<void>(),
  changes: method(noInput).returns<McpChange[]>(),
  /** swaps what is in the note for what was kept */
  swap: method(byId).returns<void>(),
}, {} as { status: McpStatus; programs: null; requests: null; changed: McpChange | null })
