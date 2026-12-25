/**
 * Slack, by a channel's incoming webhook or by an app token.
 * https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks
 * https://docs.slack.dev/reference/methods/chat.postMessage
 */
import { errorName } from '../api'
import { chunks } from '../format'
import type { NoteExport } from '../note'
import { action, DeliveryError, type Api, type Connection, type Fake, type ProviderModule, type Request } from '../provider'

/** Slack asks to keep a message's text under this; the rest goes as replies. */
const MAX = 3900

/** Slack's own flavour of Markdown. */
export function mrkdwn(markdown: string): string {
  return markdown
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, (m, at: number, all: string) => (at === 0 || all[at - 1] === '\n' ? m : '&gt;'))
    // only web and mail addresses become links: `<!channel>` or `<@id>` here would notify people
    .replace(/\[([^\][]+)\]\(([^)\s]+)\)/g, (all, label: string, href: string) => (/^(https?:\/\/|mailto:)/i.test(href) ? `<${href.replace(/\|/g, '%7C')}|${label}>` : all))
    .replace(/^(\s*)- \[ \] /gm, '$1☐ ').replace(/^(\s*)- \[x\] /gim, '$1☑ ')
    .replace(/^(\s*)[-*] /gm, '$1• ')
    // single asterisks are italics in Markdown and bold in Slack
    .replace(/(?<![*\w])\*(?![*\s])([^*\n]+?)\*(?![*\w])/g, '_$1_')
    .replace(/\*\*([^*\n]+)\*\*/g, '*$1*')
    .replace(/~~([^~\n]+)~~/g, '~$1~')
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
}

const message = (note: NoteExport): string[] => chunks([[note.title && `*${mrkdwn(note.title)}*`, note.date].filter(Boolean).join('\n'), mrkdwn(note.body)].filter(Boolean).join('\n\n').trim(), MAX)

interface Answer { ok: boolean; error?: string; [k: string]: unknown }
const AUTH = new Set(['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive'])

/** The Web API answers 200 even when it refuses, with the reason in `error`. */
async function call<T extends Answer>(api: Api, token: string, method: string, request: Request = {}, query = ''): Promise<T> {
  const answer = await api.json<T>(`https://slack.com/api/${method}${query}`, { ...request, headers: { authorization: `Bearer ${token}`, ...(request.json ? { 'content-type': 'application/json; charset=utf-8' } : {}) } })
  if (answer.ok) return answer
  const error = answer.error ?? 'unknown_error'
  if (AUTH.has(error)) throw new DeliveryError('auth_expired', 'Slack no longer accepts this token. Connect again.')
  if (error === 'ratelimited') throw new DeliveryError('rate_limited', 'Too many messages for Slack right now.', 'yes')
  if (error === 'not_in_channel' || error === 'channel_not_found') throw new DeliveryError('not_found', 'Invite the app to the channel, then try again.')
  throw new DeliveryError('rejected', errorName(error) || 'unknown_error')
}

async function channels(connection: Connection, api: Api): Promise<{ value: string; label: string }[]> {
  const token = connection.credentials.token
  if (!token) return []
  const out: { value: string; label: string }[] = []
  let cursor = ''
  for (let i = 0; i < 20; i++) {
    const page = await call<Answer & { channels?: { id: string; name: string; is_private?: boolean }[]; response_metadata?: { next_cursor?: string } }>(api, token, 'conversations.list', {},
      `?${new URLSearchParams({ types: 'public_channel,private_channel', exclude_archived: 'true', limit: '200', ...(cursor ? { cursor } : {}) })}`)
    out.push(...(page.channels ?? []).map((c) => ({ value: c.id, label: `${c.is_private ? '🔒 ' : '#'}${c.name}` })))
    cursor = page.response_metadata?.next_cursor ?? ''
    if (!cursor) break
  }
  return out.sort((a, b) => a.label.localeCompare(b.label))
}

const fake: Fake = ({ method, url, headers, body }) => {
  if (url.hostname === 'hooks.slack.com') {
    return method === 'POST' && url.pathname.startsWith('/services/') && typeof (JSON.parse(body) as { text?: unknown }).text === 'string' ? { text: 'ok' } : { status: 400, text: 'invalid_payload' }
  }
  if (url.hostname !== 'slack.com') return null
  if (!/^Bearer xox[bp]-/.test(headers.authorization ?? '')) return { json: { ok: false, error: 'invalid_auth' } }
  if (url.pathname === '/api/auth.test') return { json: { ok: true, team: 'Empresa Demo', user: 'acai', team_id: 'T000' } }
  if (url.pathname === '/api/conversations.list') return { json: { ok: true, channels: [{ id: 'C001', name: 'reunioes' }, { id: 'C002', name: 'vendas' }, { id: 'G003', name: 'diretoria', is_private: true }] } }
  if (url.pathname === '/api/chat.postMessage' && method === 'POST') {
    const sent = JSON.parse(body) as { channel?: string; text?: string }
    if (!sent.channel || !sent.text) return { json: { ok: false, error: 'invalid_arguments' } }
    return { json: { ok: true, channel: sent.channel, ts: '1700000000.000100' } }
  }
  if (url.pathname === '/api/chat.getPermalink') return { json: { ok: true, permalink: 'https://empresa-demo.slack.com/archives/C001/p1700000000000100' } }
  return { status: 404, json: { ok: false, error: 'unknown_method' } }
}

export default {
  fake,
  provider: {
    id: 'slack', name: 'Slack', category: 'chat',
    description: { pt: 'Publique o resumo da reunião em um canal.', en: 'Post the meeting summary to a channel.' },
    helpUrl: 'https://api.slack.com/apps',
    auth: {
      kind: 'fields', fields: [
        { id: 'webhookUrl', label: { pt: 'Webhook de um canal (mais simples)', en: 'A channel’s webhook (simplest)' }, type: 'url', optional: true, placeholder: 'https://hooks.slack.com/services/…' },
        { id: 'token', label: { pt: 'Ou o token de um app, para escolher o canal', en: 'Or an app token, to choose the channel' }, type: 'secret', optional: true, placeholder: 'xoxb-…' },
      ],
    },
    async connect({ credentials }, api) {
      const { token, webhookUrl } = credentials
      if (token) {
        const me = await call<Answer & { team?: string }>(api, token, 'auth.test', { method: 'POST' })
        return { account: me.team ?? 'Slack', identity: `team:${String(me.team_id ?? me.team)}` }
      }
      if (!webhookUrl) throw new DeliveryError('field_missing', 'Fill in the webhook address or the token.')
      const url = new URL(webhookUrl)
      if (url.hostname !== 'hooks.slack.com') throw new DeliveryError('bad_address', 'A Slack webhook starts with https://hooks.slack.com/.')
      return { account: `Webhook …${url.pathname.slice(-6)}`, identity: url.href }
    },
    async test({ credentials }, api) {
      // a webhook has no way to be asked anything: the only test is a real message in the channel
      if (!credentials.token) throw new DeliveryError('cannot_test', 'A webhook cannot be tested without posting a message.')
      await call(api, credentials.token, 'auth.test', { method: 'POST' })
    },
    actions: [action({
      id: 'message', label: { pt: 'Publicar mensagem', en: 'Post a message' },
      options: [{ id: 'channel', label: { pt: 'Canal (com token)', en: 'Channel (with a token)' }, type: 'choice', optional: true, requiredIfListed: true, choices: channels }],
      takesText: 'post',
      compose: message,
      show: (parts) => parts.join('\n\n* * *\n\n'),
      async run({ connection, api, payload: parts, options, step }) {
        const { token, webhookUrl } = connection.credentials
        if (!token) {
          for (const [i, text] of parts.entries()) await step(`part:${i}`, async () => { await api.raw(webhookUrl!, { method: 'POST', json: { text } }); return true })
          return {}
        }
        if (!options.channel) throw new DeliveryError('field_missing', 'Choose a channel.')
        let first = ''
        for (const [i, text] of parts.entries()) {
          const ts = await step(`part:${i}`, async () => (await call<Answer & { ts?: string }>(api, token, 'chat.postMessage', {
            method: 'POST', json: { channel: options.channel, text, unfurl_links: false, unfurl_media: false, ...(first ? { thread_ts: first } : {}) },
          })).ts ?? '')
          first ||= ts
        }
        // the link is a nicety: without it the message was still posted
        const link = await call<Answer & { permalink?: string }>(api, token, 'chat.getPermalink', {}, `?${new URLSearchParams({ channel: options.channel, message_ts: first })}`).catch(() => null)
        return link?.permalink ? { url: link.permalink } : {}
      },
    })],
  },
} satisfies ProviderModule
