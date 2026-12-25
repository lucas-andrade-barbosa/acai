/** Markup that is already safe. Only `html` and `raw` make it, so anything else is escaped on the way in. */
export class Html {
  readonly value: string
  constructor(value: string) { this.value = value }
  toString(): string { return this.value }
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => ENTITIES[c]!)

type Value = Html | string | number | false | null | undefined | Value[]
const render = (v: Value): string => {
  if (v instanceof Html) return v.value
  if (Array.isArray(v)) return v.map(render).join('')
  return v === false || v === null || v === undefined ? '' : escapeHtml(String(v))
}

/**
 * A template whose every `${}` is escaped unless it is itself `html`. Put values only in text or inside
 * quoted attributes, never in a tag name, a style or an unquoted attribute.
 */
export function html(strings: TemplateStringsArray, ...values: Value[]): Html {
  return new Html(strings.reduce((out, s, i) => out + s + (i < values.length ? render(values[i]) : ''), ''))
}

/** A name without direction marks, for where no markup can go, such as the tab's title. */
export const plain = (name: string): string => name.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')

/**
 * A name someone chose, isolated so that its direction marks cannot reorder what follows it, such as the address
 * that says who this really is. The marks are taken out as well: one of them would end the isolation early.
 */
export const bdi = (name: string): Html => html`<bdi>${plain(name)}</bdi>`

/** A dictionary text with `{placeholders}` filled with markup, everything else escaped. */
export function fill(template: string, vars: Record<string, Html | string>): Html {
  return html`${template.split(/\{(\w+)\}/).map((part, i) => (i % 2 ? vars[part] ?? '' : part))}`
}

