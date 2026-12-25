/**
 * Zapier, Make, n8n and any address that accepts a POST. The body is JSON and, when a signing secret is set, it is
 * signed as described by Standard Webhooks (https://github.com/standard-webhooks/standard-webhooks).
 */
import { createHmac } from 'node:crypto'
import type { Text } from '@shared/contracts/connectors'
import type { NoteExport } from '../note'
import { action, type Connection, type Fake, type Field, type ProviderModule } from '../provider'

export function signature(secret: string, id: string, timestamp: number, body: string): string {
  const key = secret.startsWith('whsec_') ? Buffer.from(secret.slice(6), 'base64') : Buffer.from(secret, 'utf8')
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`
}

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString())

/** What a receiver gets for a note. Parts the person left out are empty. The meeting link stays: it may carry its password. */
export const payload = (note: NoteExport) => ({
  note: { id: note.id, title: note.title, createdAt: iso(note.createdAt), startedAt: iso(note.startedAt), endedAt: iso(note.endedAt) },
  event: note.event && { title: note.event.title, startsAt: iso(note.event.startsAt), endsAt: iso(note.event.endsAt) },
  people: note.people.map((p) => ({ name: p.name, email: p.email })),
  folders: note.folders,
  tags: note.tags,
  summary: note.summary,
  notes: note.notes,
  transcript: note.transcript,
  actionItems: note.tasks.map((t) => ({ title: t.title, owner: t.owner, ownerEmail: t.ownerEmail, dueAt: iso(t.dueAt) })),
  markdown: note.body,
})

/** What happened to the note, by what an automation waits for. A note sent whole is `note.shared`, so a link has a name of its own. */
const EVENTS: Record<string, string> = {
  created: 'note.created', edited: 'note.edited', shared: 'note.link_created', ready: 'note.summary_ready', folder: 'note.added_to_folder', tag: 'note.tagged',
}
/** Which note it was, and only the parts the person ticked: one that was not, or is empty, is not there at all. */
const event = (note: NoteExport, { event: kind = '', target }: Record<string, string>) => ({
  type: EVENTS[kind] ?? 'note.event',
  data: {
    note: { id: note.id, title: note.title },
    ...(kind === 'folder' && target ? { folderId: target } : {}), ...(kind === 'tag' && target ? { tagId: target } : {}),
    ...(note.summary ? { summary: note.summary } : {}), ...(note.notes ? { notes: note.notes } : {}), ...(note.transcript ? { transcript: note.transcript } : {}),
    ...(note.people.length ? { people: note.people.map((p) => ({ name: p.name, email: p.email })) } : {}),
  },
})

async function post(connection: Connection, api: Parameters<ProviderModule['provider']['connect']>[1], type: string, id: string, data: unknown): Promise<void> {
  const body = JSON.stringify({ type, id, timestamp: new Date(api.now()).toISOString(), data })
  const timestamp = Math.floor(api.now() / 1000)
  const { url, secret, authorization } = connection.credentials
  await api.raw(url!, {
    method: 'POST', body,
    headers: {
      'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': String(timestamp),
      ...(secret ? { 'webhook-signature': signature(secret, id, timestamp, body) } : {}),
      ...(authorization ? { authorization } : {}),
    },
  })
}

function webhook(id: string, name: string, description: Text, placeholder: string, helpUrl: string | undefined, extra: Field[] = []): ProviderModule {
  return {
    provider: {
      id, name, category: 'automation', description, ...(helpUrl ? { helpUrl } : {}),
      // receivers can recognise a repeat by its webhook-id
      idempotent: true,
      auth: {
        kind: 'fields', fields: [
          { id: 'url', label: { pt: 'Endereço do webhook', en: 'Webhook address' }, type: 'url', placeholder },
          { id: 'name', label: { pt: 'Nome para reconhecer', en: 'A name to recognise it' }, type: 'text', optional: true },
          { id: 'secret', label: { pt: 'Chave de assinatura', en: 'Signing secret' }, type: 'secret', optional: true, placeholder: 'whsec_…', generate: true },
          ...extra,
        ],
      },
      async connect({ credentials }) {
        const url = new URL(credentials.url!)
        return { account: credentials.name || `${url.hostname} …${url.pathname.replace(/\/$/, '').slice(-6)}`, identity: url.href }
      },
      test: async (connection, api) => post(connection, api, 'ping', `ping_${api.now()}`, {}),
      actions: [action({
        id: 'send', label: { pt: 'Enviar para o webhook', en: 'Send to the webhook' },
        people: 'sent', also: ['event', 'folders', 'tags', 'tasks'],
        compose: payload,
        // the envelope's `id` and `timestamp` are set at the moment of sending
        show: (data) => JSON.stringify({ type: 'note.shared', data }, null, 2),
        async run({ connection, api, payload: data, deliveryId }) {
          await post(connection, api, 'note.shared', deliveryId, data)
          return {}
        },
      }), action({
        id: 'event', label: { pt: 'Avisar do que aconteceu', en: 'Tell what happened' },
        events: true, people: 'sent',
        compose: event,
        show: (p) => JSON.stringify(p, null, 2),
        async run({ connection, api, payload: { type, data }, deliveryId }) {
          await post(connection, api, type, deliveryId, data)
          return {}
        },
      })],
    },
  }
}

const authorization: Field = { id: 'authorization', label: { pt: 'Cabeçalho Authorization (se o fluxo exigir)', en: 'Authorization header (if the flow asks for one)' }, type: 'secret', optional: true, placeholder: 'Bearer …' }

/** Accepts any address that is not a known service's, so it goes last among the stand-ins. */
const fake: Fake = ({ method, url }) => (method === 'POST' && !/(^|\.)(slack|notion|hubapi|attio|pipedrive|salesforce|linear|atlassian|asana|trello|clickup|todoist|google|googleapis|microsoft|rdstation)\./.test(url.hostname) ? { json: { ok: true } } : null)

export default [
  webhook('zapier', 'Zapier', { pt: 'Dispare um Zap com cada reunião (gatilho “Webhooks by Zapier”).', en: 'Start a Zap with each meeting (“Webhooks by Zapier” trigger).' },
    'https://hooks.zapier.com/hooks/catch/…', 'https://help.zapier.com/hc/en-us/articles/8496288690317'),
  webhook('make', 'Make', { pt: 'Envie reuniões para um cenário do Make por webhook.', en: 'Send meetings to a Make scenario through a webhook.' },
    'https://hook.eu2.make.com/…', 'https://help.make.com/webhooks'),
  webhook('n8n', 'n8n', { pt: 'Envie reuniões para um fluxo do n8n (nó Webhook, endereço de produção).', en: 'Send meetings to an n8n workflow (Webhook node, production URL).' },
    'https://seu-n8n.exemplo.com/webhook/…', 'https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook/', [authorization]),
  { ...webhook('webhook', 'Webhook', { pt: 'Envie o conteúdo da reunião, assinado, para qualquer endereço seu.', en: 'Send the meeting, signed, to any address of yours.' },
    'https://…', 'https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md', [authorization]), fake },
] satisfies ProviderModule[]
