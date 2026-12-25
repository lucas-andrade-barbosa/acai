import { createHash } from 'node:crypto'
import { headerParams, isObject } from './client'

/** One tool as the person and the model both read it. */
export interface Described { name: string; title: string; description: string; input: Record<string, unknown>; reads: boolean; print: string }

export const MAX_TOOLS = 100
const MAX_DEPTH = 100, MAX_SCHEMA = 20_000, MAX_DESCRIPTION = 4000

/** Text without the characters nobody sees, which could carry something past the person. */
export const visible = (text: string): string => text.replace(/[\p{Cf}\p{Co}\p{Cs}\ufe00-\ufe0f\u{e0100}-\u{e01ef}\u115f\u1160\u3164\uffa0]|(?![\n\t])\p{Cc}/gu, '')
/** The same for every text in a value, and for the names in it. */
export function visibleIn(value: unknown, say = visible): unknown {
  if (typeof value === 'string') return say(value)
  if (Array.isArray(value)) return value.map((v) => visibleIn(v, say))
  return isObject(value) ? Object.fromEntries(Object.entries(value).map(([k, v]) => [visible(k), visibleIn(v, say)])) : value
}
/** Text without the key, as it is or as JSON or an address would write it: a server may repeat what it was sent. */
export const without = (key: string | null) => (text: string): string => [...new Set(key ? [key, JSON.stringify(key).slice(1, -1), encodeURIComponent(key)] : [])].reduce((t, k) => t.replaceAll(k, '[key]'), text)

/** Whether a value goes deeper than anybody would write it. Looked at level by level, because going down into it could end the app. */
function deep(value: unknown): boolean {
  let level = [value]
  for (let n = 0; level.length; n++) {
    if (n > MAX_DEPTH) return true
    level = level.flatMap((v) => (v && typeof v === 'object' ? Object.values(v) as unknown[] : []))
  }
  return false
}

/** The same text for the same value, however its parts are ordered. */
const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : isObject(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v)
const print = (v: unknown): string => createHash('sha256').update(JSON.stringify(sorted(v))).digest('base64url')

/** The tools that can be used, and how many cannot: without a name or a list of what they take, too large or too deep, or the same name twice. */
export function describe(raw: unknown[], key: string | null = null): { tools: Described[]; leftOut: number } {
  const tools = new Map<string, Described>(), twice = new Set<string>()
  for (const t of raw.slice(0, MAX_TOOLS)) {
    const tool = one(t, (s) => without(key)(visible(s)))
    if (!tool) continue
    if (tools.has(tool.name)) twice.add(tool.name); else tools.set(tool.name, tool)
  }
  for (const name of twice) tools.delete(name)
  return { tools: [...tools.values()], leftOut: raw.length - tools.size }
}
function one(raw: unknown, say: (text: string) => string): Described | null {
  const text = (v: unknown, most: number): string => (typeof v === 'string' ? say(v).trim().slice(0, most) : '')
  if (!isObject(raw) || deep(raw) || typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 128 || visible(raw.name) !== raw.name || /[\n\t]/.test(raw.name)) return null
  const { name, inputSchema, annotations } = raw
  if (!isObject(inputSchema) || inputSchema.type !== 'object') return null
  if (JSON.stringify(inputSchema).length > MAX_SCHEMA || !headerParams(inputSchema)) return null
  const input = visibleIn(inputSchema, say) as Record<string, unknown>
  // another name for something it takes would not be understood
  if (JSON.stringify(names(input)) !== JSON.stringify(names(inputSchema))) return null
  const says = isObject(annotations) ? annotations : {}
  return {
    name, input, title: (text(raw.title, 200) || text(says.title, 200) || name).replace(/\s+/g, ' '), description: text(raw.description, MAX_DESCRIPTION),
    reads: says.readOnlyHint === true && says.destructiveHint !== true,
    print: print([name, raw.title, raw.description, inputSchema, annotations, raw.outputSchema]),
  }
}
const names = (v: unknown): unknown => (Array.isArray(v) ? v.map(names) : isObject(v) ? Object.entries(v).map(([k, x]) => [k, names(x)]) : 0)

/** The top of a schema as every AI service takes it. */
export function forModel(schema: Record<string, unknown>): Record<string, unknown> {
  const { oneOf: _o, anyOf: _y, allOf: _l, $schema: _s, $id: _i, ...rest } = schema
  return { ...rest, type: 'object', properties: isObject(rest.properties) ? rest.properties : {} }
}

/** What a tool gave back, as text. Pictures and sound are only named. */
export function said(result: Record<string, unknown>): string {
  const parts = (Array.isArray(result.content) ? result.content : []).filter(isObject).map((c) => {
    if (c.type === 'text') return String(c.text ?? '')
    if (c.type === 'resource' && isObject(c.resource)) return typeof c.resource.text === 'string' ? c.resource.text : `(a file, not read: ${String(c.resource.uri ?? '').slice(0, 300)})`
    if (c.type === 'resource_link') return `${String(c.name ?? '')} (${String(c.uri ?? '').slice(0, 300)})`
    return c.type === 'image' || c.type === 'audio' ? `(${c.type}, not read)` : ''
  }).filter((p) => p.trim())
  return visible(parts.join('\n\n') || (result.structuredContent === undefined ? '' : deep(result.structuredContent) ? '(an answer that cannot be read)' : JSON.stringify(result.structuredContent, null, 1)))
}
