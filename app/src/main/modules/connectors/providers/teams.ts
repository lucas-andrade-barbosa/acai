/**
 * Microsoft Teams, through a Workflows webhook ("post to a channel when a webhook request is received").
 * https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/how-to/add-incoming-webhook
 */
import { truncate } from '../format'
import { action, type Api, type Connection, type Fake, type ProviderModule } from '../provider'

/** Teams refuses messages over 28 KB; this leaves room for the card around the text. */
const MAX_BYTES = 24_000

function card(title: string, subtitle: string, text: string) {
  let body = text
  const build = () => ({
    type: 'message',
    attachments: [{
      contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null,
      content: {
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.2',
        body: [
          ...(title ? [{ type: 'TextBlock', text: title, weight: 'Bolder', size: 'Large', wrap: true }] : []),
          ...(subtitle ? [{ type: 'TextBlock', text: subtitle, isSubtle: true, wrap: true }] : []),
          // one block per paragraph, so headings and lists keep their lines
          ...body.split(/\n{2,}/).filter((p) => p.trim()).map((p) => ({ type: 'TextBlock', text: p.replace(/^#{1,6}\s+(.+)$/gm, '**$1**'), wrap: true })),
        ],
      },
    }],
  })
  let out = build()
  while (Buffer.byteLength(JSON.stringify(out)) > MAX_BYTES && body.length > 200) {
    body = truncate(body, Math.floor(body.length * 0.8))
    out = build()
  }
  return out
}

const send = async (connection: Connection, api: Api, message: ReturnType<typeof card>): Promise<void> => {
  await api.raw(connection.credentials.url!, { method: 'POST', json: message })
}

const fake: Fake = ({ method, url, body }) => {
  if (!/\.(logic\.azure\.com|powerplatform\.com|webhook\.office\.com)$/.test(url.hostname)) return null
  const sent = JSON.parse(body) as { type?: string; attachments?: { contentType?: string }[] }
  const ok = method === 'POST' && sent.type === 'message' && sent.attachments?.[0]?.contentType === 'application/vnd.microsoft.card.adaptive' && Buffer.byteLength(body) <= 28_000
  return ok ? { status: 202, text: '' } : { status: 400, json: { message: 'bad card' } }
}

export default {
  fake,
  provider: {
    id: 'teams', name: 'Microsoft Teams', category: 'chat',
    description: { pt: 'Publique o resumo em um canal ou chat do Teams.', en: 'Post the summary to a Teams channel or chat.' },
    helpUrl: 'https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/how-to/add-incoming-webhook',
    auth: {
      kind: 'fields', fields: [
        { id: 'url', label: { pt: 'Endereço do webhook (Fluxos de trabalho)', en: 'Webhook address (Workflows)' }, type: 'url', placeholder: 'https://….logic.azure.com/workflows/…' },
        { id: 'name', label: { pt: 'Nome do canal, para reconhecer', en: 'Channel name, to recognise it' }, type: 'text', optional: true },
      ],
    },
    async connect({ credentials }) {
      const url = new URL(credentials.url!)
      return { account: credentials.name || `Teams …${url.pathname.slice(-6)}`, identity: url.href }
    },
    test: (connection, api) => send(connection, api, card('Açaí', '', 'Conexão funcionando. / The connection works.')),
    actions: [action({
      id: 'message', label: { pt: 'Publicar no canal', en: 'Post to the channel' },
      takesText: 'post', onlyTakes: true,
      compose: (note) => card(note.title, note.date, note.body),
      show: (message) => message.attachments[0]!.content.body.map((block) => block.text).join('\n\n'),
      async run({ connection, api, payload }) {
        await send(connection, api, payload)
        return {}
      },
    })],
  },
} satisfies ProviderModule
