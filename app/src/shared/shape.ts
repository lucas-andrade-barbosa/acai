import type { DocNode } from './types'

/** Attributes that say something: not the empty ones an editor adds on its own when it loads a document. */
export const attrsOf = (n: DocNode): [string, unknown][] => Object.entries(n.attrs ?? {}).filter(([k, v]) => v !== null && v !== undefined && !(k === 'start' && v === 1)).sort(([a], [b]) => a.localeCompare(b))
export const markOf = (m: NonNullable<DocNode['marks']>[number]): string => (m.type === 'link' ? `link ${String(m.attrs?.href)}` : m.type)
/** All that tells one part of a document from another. */
export const shape = (n: DocNode): unknown => [n.type, n.text ?? '', attrsOf(n), (n.marks ?? []).map(markOf).sort(), (n.content ?? []).map(shape)]
