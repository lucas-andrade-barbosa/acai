/** Encrypts what must be read again, such as the key of an AI service. The secret is the server's, never in the database. */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

const VERSION = 'v1'
const keyOf = (secret: string): Buffer => Buffer.from(hkdfSync('sha256', secret, '', 'acai sealed values', 32))

/** `place` says what the value is and whose: sealed text copied to another place does not open there. */
export function seal(secret: string, place: string, text: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', keyOf(secret), iv).setAAD(Buffer.from(place))
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  return [VERSION, ...[iv, cipher.getAuthTag(), data].map((b) => b.toString('base64url'))].join('.')
}

/** Null when it was sealed with another secret, for another place, or changed since. */
export function unseal(secret: string, place: string, sealed: string): string | null {
  const [version, ...parts] = sealed.split('.')
  if (version !== VERSION || parts.length !== 3) return null
  const [iv, tag, data] = parts.map((p) => Buffer.from(p, 'base64url'))
  try {
    const open = createDecipheriv('aes-256-gcm', keyOf(secret), iv!, { authTagLength: 16 }).setAAD(Buffer.from(place)).setAuthTag(tag!)
    return Buffer.concat([open.update(data!), open.final()]).toString('utf8')
  } catch { return null }
}
