/** `acai://` links. Any web page can fire one, so this is a closed list: anything else is not a link. */
export type Link = { kind: 'home' } | { kind: 'new' } | { kind: 'record' } | { kind: 'note'; id: string } | { kind: 'settings'; page: string }

// matched on the raw text, so nothing is decoded or normalised into something allowed; Windows may add the last slash
const PATTERN = /^(?:(home|new|record)|note\/([A-Za-z0-9_-]{1,64})|settings\/([a-z0-9-]{1,40}))\/?$/

export function parseLink(raw: string): Link | null {
  if (raw.length > 200 || raw.slice(0, 7).toLowerCase() !== 'acai://') return null
  const m = PATTERN.exec(raw.slice(7))
  if (!m) return null
  if (m[1]) return { kind: m[1] as 'home' | 'new' | 'record' }
  return m[2] ? { kind: 'note', id: m[2] } : { kind: 'settings', page: m[3]! }
}

/** The arguments of a launch that claim to be our links; switches and file paths are someone else's business. */
export const linkArgs = (argv: readonly string[]): string[] => argv.filter((a) => /^acai:/i.test(a))
