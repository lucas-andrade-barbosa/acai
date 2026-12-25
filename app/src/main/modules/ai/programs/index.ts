/**
 * Asking through a provider's own program, installed on this computer and signed in by the person, so that their plan
 * answers. The program is only ever run as it is: Açaí reads none of what it keeps and never speaks in its name.
 *
 * Meeting text is written by other people, so a program is used only with its own tools, its files, the web and its
 * add-ons turned off, in an empty folder. One that does not show that it did so is stopped before its answer is read.
 * Açaí's tools are still Açaí's to run: the model asks for one in words, and the app decides.
 */
import { AppError } from '@shared/contract'
import type { Effort } from '@shared/ai-models'
import type { Elsewhere } from '@shared/contracts/ai'
import { parseArgs } from '../http'
import type { Adapter, Exchange, Listed, StartOptions, StepReply, ToolCall, ToolResult } from '../types'

/** How a program is started. `prefix` comes before its arguments. */
export interface Command { command: string; prefix: string[] }

export type { Elsewhere }
/** The sign-in the program has. `elsewhere` is where a question would go instead of just to the person's own plan. */
export interface Account { signedIn: boolean; elsewhere: Elsewhere[] }

export interface Program {
  /** as the person knows it */
  name: string
  /** where to read how to install it */
  installUrl: string
  /** choices of model it takes, as it tells them itself; asking for them asks no model */
  models(at: Command): Promise<Listed[]>
  /** what its short names stood for when it last told */
  latest(): Record<string, string>
  /** whether it has been asked for them lately */
  asked(): boolean
  /** whether a name of a model means nothing to the service itself */
  onlyHere(model: string): boolean
  /** whether this copy of it is known to take a name the service itself knows */
  takes(at: Command, model: string): Promise<boolean>
  /** the command that updates the copy last asked for its models, or null when it cannot be told from where that one is */
  update(): string | null
  tiers: { smart: string; fast: string }
  find(): Promise<Command | null>
  account(at: Command): Promise<Account>
  /** the arguments of its own sign-in, which the person goes through in a window they can see */
  login: string[]
  /** one question, one answer */
  /** `accepted` is what of `elsewhere` the person said yes to */
  run(at: Command, ask: { model: string; /** only when the person chose one */ effort?: Effort | undefined; system: string; prompt: string; accepted: Elsewhere[]; signal: AbortSignal; onText(delta: string): void }): Promise<string>
  /** ends whatever is running and removes what it wrote */
  stop(): void
}

/** The program's own words say that the effort asked for is what was refused. */
export class EffortRefused extends AppError {}

const OPEN = '<tool_call>'
const CALL = /<tool_call>([\s\S]*?)(?:<\/tool_call>|$)/g

const protocol = (tools: StartOptions['tools']): string => `You can use the tools listed below. The application runs them, not you. To use one, write nothing but one or more lines of the form
${OPEN}{"name":"<tool>","input":{}}</tool_call>
and stop; their results come in the next message. When you need no tool, answer as usual and never write that tag.
Tools:
${JSON.stringify(tools)}`

/** Passes on what is written, keeping back anything that is, or may turn out to be, a request for a tool. */
export function withoutCalls(onText: (delta: string) => void): { push(delta: string): void; end(): void } {
  let held = '', called = false
  return {
    push(delta) {
      if (called) return
      held += delta
      const at = held.indexOf(OPEN)
      if (at >= 0) { called = true; const before = held.slice(0, at).trimEnd(); if (before) onText(before); held = ''; return }
      let keep = Math.min(held.length, OPEN.length - 1)
      while (keep && !OPEN.startsWith(held.slice(-keep))) keep--
      // the space before a request goes with it
      const out = held.slice(0, held.length - keep).trimEnd()
      held = held.slice(out.length)
      if (out) onText(out)
    },
    end() { if (!called && held) onText(held); held = '' },
  }
}

class ProgramExchange implements Exchange {
  private turns: string[]
  private asked = 0
  /** the effort the person chose, until the program refuses it */
  private picked: boolean
  constructor(private program: Program, private accepted: Elsewhere[], private o: StartOptions) {
    if (o.messages.some((m) => m.role === 'user' && m.images?.length)) throw new AppError('ai_refused_request', `${program.name}: pictures cannot be sent this way`)
    this.picked = o.picked
    const [only] = o.messages
    this.turns = o.messages.length === 1 && only!.role === 'user' ? [only!.content]
      : ['This is the conversation so far. Answer its last message.', ...o.messages.map((m) => `<${m.role}>\n${m.content}\n</${m.role}>`)]
  }

  answer(results: ToolResult[]): void {
    for (const r of results) this.turns.push(`<tool_result name="${r.name}">\n${r.failed ? `Error: ${r.text}` : r.text}\n</tool_result>`)
  }

  async step(): Promise<StepReply> {
    const { model, effort, system, tools, signal, onText } = this.o
    const shown = tools.length ? withoutCalls(onText) : { push: onText, end: () => undefined }
    let wrote = false
    const at = await this.program.find()
    if (!at) throw new AppError('ai_no_program', `${this.program.name} is not installed`)
    const ask = () => this.program.run(at, {
      model, effort: this.picked ? effort : undefined, signal, onText: (delta) => { wrote = true; shown.push(delta) }, accepted: this.accepted,
      system: tools.length ? `${system}\n\n${protocol(tools)}` : system,
      prompt: this.turns.join('\n\n'),
    })
    const written = await ask().catch(async (e: unknown) => {
      if (!(e instanceof EffortRefused) || wrote || !this.picked) throw e
      this.picked = false
      const text = await ask()
      this.o.withoutEffort('refused')
      return text
    })
    shown.end()
    const calls: ToolCall[] = []
    const asking: string[] = []
    if (tools.length) {
      // a model can go on to invent the result and the answer: none of that counts
      for (const [whole, body] of written.split('<tool_result')[0]!.matchAll(CALL)) {
        asking.push(whole)
        const raw = body!.trim()
        const { input, broken } = parseArgs(raw)
        const call = input as { name?: unknown; input?: unknown } | null
        calls.push({ id: `call_${++this.asked}`, name: String(call?.name ?? ''), input: call?.input ?? {}, ...(broken || !call?.name ? { broken: raw.slice(0, 2000) } : {}) })
      }
    }
    const before = written.slice(0, written.indexOf(OPEN)).trim()
    if (calls.length) this.turns.push(`<assistant>\n${[before, ...asking].filter(Boolean).join('\n')}\n</assistant>`)
    return { text: calls.length ? before : written, calls, stopped: 'end' }
  }
}

export const programAdapter = (program: Program, accepted: Elsewhere[]): Adapter => ({
  start: (o) => new ProgramExchange(program, accepted, o),
  models: async () => {
    const at = await program.find()
    if (!at) throw new AppError('ai_no_program', `${program.name} is not installed`)
    return program.models(at)
  },
})
