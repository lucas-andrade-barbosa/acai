import { z } from 'zod'

/** One request/response operation. The main process validates the input at the boundary. */
export interface Method<I extends z.ZodType = z.ZodType, O = unknown> { input: I; output?: O }
export type Methods = Record<string, Method>
export type Events = Record<string, unknown>

export interface Contract<M extends Methods = Methods, E extends Events = Events> { name: string; methods: M; events: E }

/** Declares an operation: `method(z.object({ id: z.string() })).returns<Note>()`. */
export function method<I extends z.ZodType>(input: I) {
  return { returns: <O>(): Method<I, O> => ({ input }) }
}
export const noInput = z.void()

/**
 * Declares a feature's whole main <-> renderer surface. Channels are `<name>.<method>` and `<name>:<event>`.
 * Events are types only: `defineContract('notes', {...}, {} as { changed: { id: string } })`.
 */
export function defineContract<const N extends string, M extends Methods, E extends Events>(name: N, methods: M, events: E): Contract<M, E> & { name: N } {
  return { name, methods, events }
}

export type InputOf<M> = M extends Method<infer I, unknown> ? z.input<I> : never
export type ParsedOf<M> = M extends Method<infer I, unknown> ? z.output<I> : never
export type OutputOf<M> = M extends Method<z.ZodType, infer O> ? O : never

/** What a main-process module implements. */
export type Handlers<C extends Contract> = {
  [K in keyof C['methods']]: (input: ParsedOf<C['methods'][K]>, ctx: { senderId: number }) => OutputOf<C['methods'][K]> | Promise<OutputOf<C['methods'][K]>>
}
/** What the renderer calls. */
export type Client<C extends Contract> = {
  [K in keyof C['methods']]: (...args: InputOf<C['methods'][K]> extends void ? [] : [InputOf<C['methods'][K]>]) => Promise<OutputOf<C['methods'][K]>>
}

export interface IpcError { code: string; message: string }
export type IpcResult = { ok: true; value: unknown } | { ok: false; error: IpcError }

/** An error whose message is safe and useful to show. `code` picks the translated text in the renderer. */
export class AppError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'AppError' }
}
