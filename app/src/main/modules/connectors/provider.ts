/**
 * What a service has to offer to be connected. Each file in providers/ is self-contained: what it asks for, what it
 * can do with a note, the words shown on the Connect page and a stand-in for its API used by tests and demo runs.
 * See docs/connectors/adding-a-provider.md.
 */
import type { OAuthConfig } from '../../lib/oauth'
import type { Comparison, Extra, FormerTask, Loss, PeopleUse, TaskOutcome, TakesText, Text } from '@shared/contracts/connectors'
import type { NoteExport } from './note'

export type Category = 'chat' | 'docs' | 'mail' | 'crm' | 'tasks' | 'automation' | 'files'

export interface Field {
  id: string
  label: Text
  /** `secret` and `url` are stored encrypted (an address often carries its own token); `text` is kept as it is */
  type: 'secret' | 'url' | 'text' | 'folder'
  optional?: boolean
  placeholder?: string
  /** offers to make a random signing key for the person to copy to the other side */
  generate?: boolean
}

export interface Connection {
  id: string
  account: string
  /** what the person typed; for sign-in providers it also carries a fresh `accessToken` */
  credentials: Record<string, string>
  /** what `connect` found out, such as a workspace id or the API host */
  config: Record<string, string>
}

export interface Request {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  headers?: Record<string, string>
  /** sent as JSON */
  json?: unknown
  /** sent as a form */
  form?: Record<string, string>
  body?: string
}
/** The network, with failures turned into errors that say whether trying again is safe. */
export interface Api {
  /** the parsed JSON answer, or `{}` when there is none */
  json<T = Record<string, unknown>>(url: string, request?: Request): Promise<T>
  raw(url: string, request?: Request): Promise<Response>
  now(): number
}

export interface Choice { value: string; label: string }
/** What a list is made from; everything but the language is empty unless the option says it is searched. */
export interface Ask {
  lang: 'pt-BR' | 'en'
  /** `people`: the addresses of this note's others, once the person asked to look them up */
  emails: string[]
  /** `typed`: what the person typed, never filled in from the note */
  text: string
}
export interface Option {
  id: string
  label: Text
  /** `items` picks the note's action items (their references, comma-separated); `switch` is `1` when on */
  type: 'choice' | 'text' | 'items' | 'switch'
  optional?: boolean
  placeholder?: string
  choices?(connection: Connection, api: Api, ask: Ask): Promise<Choice[]>
  /**
   * The list comes from a search the person starts, by the meeting's people or by words of their own, and only what it
   * showed them can be sent to. Goes with `perNote`.
   */
  search?: 'people' | 'typed'
  /** optional only because some connections have nothing to list: when there is a list, one must be picked */
  requiredIfListed?: boolean
  /** who or what this one note goes to: never filled in again for another note, and a chosen one is named in the preview */
  perNote?: boolean
}

export interface Job<P = unknown> {
  connection: Connection
  api: Api
  /** what `compose` made of the note: the only thing about it that may be sent */
  payload: P
  options: Record<string, string>
  /** stable across retries: services that take an idempotency key or message id get this */
  deliveryId: string
  /**
   * For deliveries made of several writes. Runs `work` once: after a failure and a retry, steps that succeeded are
   * not repeated and their saved result is returned. `work` returns something JSON can hold.
   */
  step<T>(key: string, work: () => Promise<T>, label?: string): Promise<T>
  /**
   * For a record just created, inside the step that created it: notes what it holds, so that it can be brought up to
   * date later. It has to be then: by the end of a send, or on a later try, someone may have edited it there.
   */
  remember(id: string, label?: string): Promise<Made>
  /** keeps the link of a task made or found for an action item, at once, so it is there even if a later one fails */
  created(item: string, url: string, unassigned: boolean): void
  /** what this app knows it made for the item with this service, here and in other places */
  made(item: string): { here: string | null; elsewhere: { url: string; where: string } | null; unconfirmed: boolean }
  /** written before asking for a task to be created, and taken back when it is certain it was not */
  trying(item: string): void
  settled(item: string): void
  /** a creation here whose answer never came: by this delivery or another, and whether this one asked only moments ago */
  tried(item: string): { mine: boolean; recent: boolean } | null
  /** the references of the items this one was before it was reworded, whose task it took over */
  aliases(item: string): string[]
  /** what became of an action item, kept with the delivery: never its title */
  report(outcome: Omit<TaskOutcome, 'title'>): void
}

/** A record a send created: what is needed to find it again, and whom it is on. */
export interface Made { id: string; label?: string; seen?: string | null; sent?: string }
/** For services that let a record be read again and rewritten: then a note already sent can be brought up to date. */
export interface Records<P = any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  /** everything in the record that a person could change there, exactly as the service gives it; undefined when the answer does not carry it */
  read(connection: Connection, api: Api, id: string): Promise<string | undefined>
  /** what `write` may not keep of what the record has now, to warn before it; `read` does not notice it */
  loses?(connection: Connection, api: Api, id: string): Promise<Loss[]>
  /** `loses` cannot tell, so every rewrite may take something away: the person may still do it, a rule never does it by itself */
  alwaysLoses?: boolean
  write(connection: Connection, api: Api, id: string, payload: P): Promise<void>
  /** what `write` leaves, in the shape `read` answers in */
  next(payload: P): string
  /** either of those as bare words, to show and to compare */
  words(content: string): string
}

export interface Action<P = any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  id: string
  label: Text
  /**
   * It is a message to people, so a text of its own may go in place of the note (`Written`): then there is no date, and the title
   * may be empty. 'draft' makes one there and sends nothing, which the follow-up message needs.
   */
  takesText?: TakesText
  /** the service answers that it took it, before it is there */
  onlyTakes?: true
  /** Tells of something that happened to a note, which an automation names in `options.event`: it is not offered for sending a note. */
  events?: boolean
  options?: Option[]
  /** how the addresses of the meeting's people are used; an automation says so on its screen, and `lookup` cannot work without them */
  people?: PeopleUse
  /** what `compose` puts in whichever parts were chosen, besides the title and the date */
  also?: Extra[]
  /**
   * What a try whose answer was lost may have made, looked up by that delivery's id; null when it is not there. With
   * it, the service never makes a second one without looking. `run` must leave the id in what it creates. 'unsure' when
   * it was not seen and may still be there, moved or archived: the person is asked before another is made.
   */
  find?(search: { connection: Connection; api: Api; options: Record<string, string>; mark: string }): Promise<{ url?: string } | null | 'unsure'>
  /** what stays the same of the chosen destination when things there are renamed; without it, the options as they are */
  place?(options: Record<string, string>): string
  /** everything about the note that will leave the app, as the service gets it; the same note must give the same answer */
  compose(note: NoteExport, options: Record<string, string>): P
  /** `compose`'s answer as the person reads it before sending */
  show(payload: P): string
  /** `url` opens what was created, when the service has a page for it; `made` is what `records` can rewrite later */
  run(job: Job<P>): Promise<{ url?: string; made?: Made[] }>
  records?: Records<NoInfer<P>>
  /** for actions that make tasks: reading what is there, before anything is sent */
  tasks?: {
    compare(spot: Pick<Job, 'connection' | 'api' | 'options'>, payload: P, item: string, aliases: string[]): Promise<Comparison | null>
    /** the tasks these references are found in, in the chosen place */
    titles(spot: Pick<Job, 'connection' | 'api' | 'options'>, marks: string[]): Promise<FormerTask[]>
  }
}
/** Ties the three together so that `run` knows the shape `compose` made. */
export const action = <P>(a: Action<P>): Action => a

export type Auth =
  | { kind: 'fields'; fields: Field[] }
  | {
    kind: 'oauth'
    /** `google` and `microsoft` take the client from settings; `own` takes it from `fields` */
    client: 'google' | 'microsoft' | 'own'
    fields?: Field[]
    /** `tenant`: the Microsoft organisation saved in settings */
    config(client: { clientId: string; clientSecret: string | null; tenant?: string }, fields: Record<string, string>): OAuthConfig
    /** extra values from the token answer to keep in the connection's config */
    keep?: string[]
    /** what demo runs use in place of `keep`, since nobody signs in */
    demo?: Record<string, string>
  }

export interface Provider {
  id: string
  name: string
  category: Category
  description: Text
  auth: Auth
  /** where the person gets what `auth` asks for */
  helpUrl?: string
  /** true when sending again cannot create a duplicate, so an unclear failure is retried too */
  idempotent?: boolean
  /**
   * Checks what was typed and names the account. `identity` is the real destination (an address, a workspace id):
   * connecting the same one again replaces its access, and two different ones are never merged, whatever their names.
   */
  connect(connection: Connection, api: Api): Promise<{ account: string; identity: string; config?: Record<string, string> }>
  /** what the Test button does, when checking the account is not enough (a webhook only shows it works by receiving) */
  test?(connection: Connection, api: Api): Promise<void>
  actions: Action[]
  /** read-only lookup offered to chat */
  search?(connection: Connection, api: Api, query: string): Promise<{ title: string; url?: string; text?: string }[]>
}

/** A stand-in for the service's API. Returns null for requests that are not its own. */
export type Fake = (request: { method: string; url: URL; headers: Record<string, string>; body: string }) =>
  { status?: number; json?: unknown; text?: string; headers?: Record<string, string> } | null

export interface ProviderModule { provider: Provider; fake?: Fake }

export class DeliveryError extends Error {
  constructor(
    readonly code: string, message: string,
    /** `yes`: nothing was written, try again. `maybe`: unclear whether it was written. `no`: trying again will not help. */
    readonly retry: 'yes' | 'maybe' | 'no' = 'no',
    readonly retryAfterMs?: number,
  ) { super(message); this.name = 'DeliveryError' }
}
