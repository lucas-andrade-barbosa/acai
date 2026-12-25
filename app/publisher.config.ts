/**
 * The sign-in clients of whoever publishes a build, read from the environment while it is built. They are never in the
 * repository: Google's terms do not allow credentials in open source code, and a fork brings its own. A build without
 * them is a complete app that offers other ways to connect. docs/connectors/google.md says how to get them.
 */
import type { Publisher } from './src/main/publisher'

const SHAPES = {
  ACAI_GOOGLE_CLIENT_ID: /^[\w-]+\.apps\.googleusercontent\.com$/,
  ACAI_GOOGLE_CLIENT_SECRET: /^[\w-]+$/,
  ACAI_MICROSOFT_CLIENT_ID: /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i,
} as const

/** Stops the build at a value that cannot be right: it would become a button that never works. Errors name the variable, never its value. */
export function publisherFrom(env: Record<string, string | undefined>): Publisher {
  const read = (name: keyof typeof SHAPES): string | null => {
    // a secret that is not set reaches a workflow as an empty text
    const value = env[name]?.trim()
    if (!value) return null
    if (!SHAPES[name].test(value)) throw new Error(`${name} does not look like what it should be. See docs/connectors.`)
    return value
  }
  const google = read('ACAI_GOOGLE_CLIENT_ID'), secret = read('ACAI_GOOGLE_CLIENT_SECRET'), microsoft = read('ACAI_MICROSOFT_CLIENT_ID')
  if (secret && !google) throw new Error('ACAI_GOOGLE_CLIENT_SECRET is set without ACAI_GOOGLE_CLIENT_ID.')
  return {
    google: google ? { clientId: google, clientSecret: secret, verified: env.ACAI_GOOGLE_VERIFIED?.trim() === 'true' } : null,
    microsoft: microsoft ? { clientId: microsoft } : null,
  }
}
