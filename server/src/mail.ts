import { createTransport } from 'nodemailer'
import type { Config } from './config.ts'

export interface Mail { to: string; subject: string; text: string }
export interface Mailer { enabled: boolean; send(mail: Mail): Promise<void> }

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Node's own errors repeat the whole address, password included, and end up in the log. */
function parts(smtpUrl: string): { url: URL; user: string; pass: string } {
  try {
    const url = new URL(smtpUrl)
    return { url, user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) }
  } catch {
    throw new Error('ACAI_SMTP_URL is not a valid address. In the user and password, characters such as # / ? % @ : must be percent-encoded: # is %23, @ is %40.')
  }
}

export function smtpOptions(smtpUrl: string) {
  const { url, user, pass } = parts(smtpUrl)
  if (url.protocol !== 'smtp:' && url.protocol !== 'smtps:') throw new Error('ACAI_SMTP_URL must start with smtp:// or smtps://')
  const secure = url.protocol === 'smtps:'
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(url.port || (secure ? 465 : 587)),
    secure,
    // sign-in links must not cross a network in the clear
    requireTLS: !secure && !LOOPBACK.has(url.hostname),
    ...(user ? { auth: { user, pass } } : {}),
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
  }
}

export function createMailer(config: Pick<Config, 'smtpUrl' | 'mailFrom'>): Mailer {
  if (!config.smtpUrl) return { enabled: false, send: () => Promise.reject(new Error('email is not set up')) }
  const transport = createTransport(smtpOptions(config.smtpUrl))
  return { enabled: true, send: async (mail) => { await transport.sendMail({ from: config.mailFrom, ...mail }) } }
}
