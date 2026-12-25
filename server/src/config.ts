import { isIP } from 'node:net'

/** Everything the operator can set, read once from the environment. */
export interface Config {
  /** address people use to reach the server, without a trailing slash */
  publicUrl: string
  host: string
  port: number
  /** folder that holds the database */
  dataDir: string
  smtpUrl: string | null
  mailFrom: string
  /** set only when a reverse proxy in front adds `X-Forwarded-For` */
  trustProxy: boolean
  /** most shared text, in bytes, one person can keep on the server */
  shareQuotaBytes: number
  /** encrypts the keys that administrators save; without it none can be saved */
  secret: string | null
  /** AI servers of one's own that administrators may choose; no other address is ever called */
  aiAddresses: string[]
}

/** A name without dots is one of this network, such as another container. */
function nearby(host: string): boolean {
  if (host === 'localhost' || host === '[::1]' || !/[.:]/.test(host)) return true
  return isIP(host) === 4 && /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
}

function aiAddress(value: string): string {
  const url = URL.parse(value)
  if (!url || !/^https?:$/.test(url.protocol) || url.search || url.hash) throw new Error('ACAI_AI_ADDRESSES must be web addresses separated by commas, such as https://ai.example.org/v1')
  if (url.username || url.password) throw new Error('ACAI_AI_ADDRESSES must not hold a user name or password: administrators save the key on their page.')
  if (url.protocol === 'http:' && !nearby(url.hostname)) throw new Error('ACAI_AI_ADDRESSES must use https:// outside your own network.')
  return url.href.replace(/\/+$/, '')
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.ACAI_PORT ?? 8787)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('ACAI_PORT must be a port number.')
  const url = URL.parse(env.ACAI_PUBLIC_URL || `http://localhost:${port}`)
  if (url?.protocol !== 'https:' && url?.protocol !== 'http:') throw new Error('ACAI_PUBLIC_URL must start with https:// or http://')
  if (url.pathname !== '/') throw new Error('ACAI_PUBLIC_URL must not have a path: serve Açaí at the root of its own name.')
  const quota = Number(env.ACAI_SHARE_QUOTA_MB ?? 200)
  if (!Number.isFinite(quota) || quota <= 0) throw new Error('ACAI_SHARE_QUOTA_MB must be a number of megabytes.')
  const secret = env.ACAI_SECRET?.trim() || null
  if (secret && secret.length < 32) throw new Error('ACAI_SECRET must have at least 32 characters. Make one with: openssl rand -base64 32')
  return {
    publicUrl: url.origin,
    host: env.ACAI_HOST || '127.0.0.1',
    port,
    dataDir: env.ACAI_DATA || './data',
    smtpUrl: env.ACAI_SMTP_URL || null,
    mailFrom: env.ACAI_MAIL_FROM || `acai@${url.hostname}`,
    trustProxy: env.ACAI_TRUST_PROXY === '1',
    shareQuotaBytes: quota * 1024 * 1024,
    secret,
    aiAddresses: [...new Set((env.ACAI_AI_ADDRESSES ?? '').split(',').map((v) => v.trim()).filter(Boolean).map(aiAddress))],
  }
}
