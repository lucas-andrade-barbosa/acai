import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto'

export const newId = (): string => randomUUID()
/** 256 bits of randomness, safe in a URL. */
export const newToken = (): string => randomBytes(32).toString('base64url')
/** Tokens are stored only as their hash, so a copy of the database signs nobody in. */
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex')

export function sameText(a: string, b: string): boolean {
  const x = createHash('sha256').update(a).digest(), y = createHash('sha256').update(b).digest()
  return timingSafeEqual(x, y)
}

// OWASP's scrypt setting for interactive sign-in: 32 MiB per guess
const COST = { log2N: 15, r: 8, p: 3 }
const derive = (password: string, salt: Buffer, log2N: number, r: number, p: number): Promise<Buffer> => {
  const options: ScryptOptions = { N: 2 ** log2N, r, p, maxmem: 128 * 1024 * 1024 }
  return new Promise((resolve, reject) => scrypt(password.normalize('NFKC'), salt, 64, options, (e, key) => (e ? reject(e) : resolve(key))))
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await derive(password, salt, COST.log2N, COST.r, COST.p)
  return ['scrypt', COST.log2N, COST.r, COST.p, salt.toString('base64url'), key.toString('base64url')].join('$')
}

/** Takes as long for a missing account as for a wrong password, so neither can be told apart by time. */
export async function checkPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const real = stored?.startsWith('scrypt$') ? stored : null
  const [, log2N, r, p, salt, key] = (real ?? ['scrypt', COST.log2N, COST.r, COST.p, 'AAAAAAAAAAAAAAAAAAAAAA', ''].join('$')).split('$')
  const actual = await derive(password, Buffer.from(salt!, 'base64url'), Number(log2N), Number(r), Number(p))
  const expected = Buffer.from(key!, 'base64url')
  return !!real && expected.length === actual.length && timingSafeEqual(actual, expected)
}
