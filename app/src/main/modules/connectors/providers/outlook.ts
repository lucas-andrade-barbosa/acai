/**
 * Outlook drafts, with the person's own Microsoft app registration. Nothing is ever emailed: a draft is left in their
 * mailbox for them to read and send. Each draft carries a property of ours, looked for before creating, so a lost
 * answer does not leave two.
 * https://learn.microsoft.com/en-us/graph/api/user-post-messages
 * https://learn.microsoft.com/en-us/graph/api/singlevaluelegacyextendedproperty-post-singlevalueextendedproperties
 * https://learn.microsoft.com/en-us/graph/api/singlevaluelegacyextendedproperty-get
 */
import { grantedScopes } from '../../../lib/oauth'
import { escapeHtml, htmlText, markdownToHtml, withPeople } from '../format'
import { action, DeliveryError, type Api, type Connection, type Fake, type ProviderModule } from '../provider'

const BASE = 'https://graph.microsoft.com/v1.0'
const PROPERTY = 'String {7c0a5b2e-3f4d-4a6b-9e2a-5d1c8b9f0a31} Name AcaiDelivery'
const ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/
const headers = (c: Connection) => ({ authorization: `Bearer ${c.credentials.accessToken}` })

async function draftOf(connection: Connection, api: Api, delivery: string): Promise<string | null> {
  const $filter = `singleValueExtendedProperties/Any(ep: ep/id eq '${PROPERTY}' and ep/value eq '${delivery.replace(/'/g, "''")}')`
  const found = await api.json<{ value?: { webLink?: string }[] }>(`${BASE}/me/messages?${new URLSearchParams({ $filter, $select: 'id,webLink' })}`, { headers: headers(connection) })
  return found.value?.length ? found.value[0]!.webLink ?? '' : null
}

const drafts: { delivery: string; webLink: string }[] = []
const fake: Fake = ({ method, url, headers: h, body }) => {
  if (url.hostname !== 'graph.microsoft.com' || !/^\/v1\.0\/me(\/messages)?$/.test(url.pathname)) return null
  if (!/^Bearer .+/.test(h.authorization ?? '')) return { status: 401, json: { error: { code: 'InvalidAuthenticationToken' } } }
  if (url.pathname === '/v1.0/me') return { json: { id: 'ms-1', mail: 'voce@empresa-demo.com.br', userPrincipalName: 'voce@empresa-demo.com.br' } }
  if (method === 'GET') {
    const filter = url.searchParams.get('$filter') ?? ''
    return { json: { value: drafts.filter((d) => filter.includes(`ep/value eq '${d.delivery}'`)).map((d) => ({ webLink: d.webLink })) } }
  }
  const message = JSON.parse(body) as { subject?: string; body?: { contentType?: string }; singleValueExtendedProperties?: { id: string; value: string }[] }
  const mark = message.singleValueExtendedProperties?.find((p) => p.id === PROPERTY)?.value
  if (message.subject === undefined || message.body?.contentType !== 'HTML' || !mark) return { status: 400, json: { error: { code: 'ErrorInvalidRequest' } } }
  const webLink = `https://outlook.office365.com/owa/?ItemID=draft-${drafts.length + 1}&exvsurl=1`
  drafts.push({ delivery: mark, webLink })
  return { status: 201, json: { id: `draft-${drafts.length}`, isDraft: true, webLink } }
}

export default {
  fake,
  provider: {
    id: 'outlook', name: 'Outlook', category: 'mail',
    description: {
      pt: 'Deixe um rascunho de acompanhamento pronto para revisar. A Microsoft pede permissão para ler e gravar e-mail; o Açaí só cria o rascunho.',
      en: 'Leave a follow-up draft ready to review. Microsoft asks for permission to read and write mail; Açaí only creates the draft.',
    },
    helpUrl: 'https://entra.microsoft.com/',
    auth: {
      kind: 'oauth', client: 'microsoft',
      fields: [{ id: 'tenant', label: { pt: 'Organização (ID do locatário)', en: 'Organisation (tenant ID)' }, type: 'text', optional: true, placeholder: 'common' }],
      config({ clientId, tenant: saved }, fields) {
        // an app registered for one organisation is refused at `common`: the one saved for the calendar serves here too
        const tenant = encodeURIComponent(fields.tenant || saved || 'common')
        return {
          authUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`, tokenUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
          clientId, redirectHost: 'localhost', scopes: ['offline_access', 'User.Read', 'Mail.ReadWrite'], authParams: { prompt: 'select_account' },
        }
      },
      keep: ['scope'],
      demo: { scope: 'User.Read Mail.ReadWrite' },
    },
    idempotent: true,
    async connect(connection, api) {
      // checked before anything is saved
      if (!grantedScopes(['Mail.ReadWrite'], connection.config)('mail.readwrite')) {
        throw new DeliveryError('mail_permission_missing', 'Microsoft did not grant the mail permission. Nothing was saved.')
      }
      const me = await api.json<{ id?: string; mail?: string; userPrincipalName?: string }>(`${BASE}/me`, { headers: headers(connection) })
      if (!me.id) throw new DeliveryError('bad_answer', 'Microsoft did not say who this is.')
      return { account: me.mail || me.userPrincipalName || 'Outlook', identity: me.id }
    },
    actions: [action({
      id: 'draft', label: { pt: 'Criar rascunho (não envia)', en: 'Create a draft (does not send)' },
      takesText: 'draft',
      options: [{ id: 'to', label: { pt: 'Para (em branco: os participantes)', en: 'To (blank: the people in the meeting)' }, type: 'text', optional: true, perNote: true }],
      compose(note, options) {
        const typed = (options.to ?? '').split(/[,;\s]+/).filter(Boolean)
        const to = typed.length ? typed : note.attendees.map((a) => a.email).filter((a) => ADDRESS.test(a))
        return { lang: note.lang, to, title: note.title.replace(/[\r\n]+/g, ' '), date: note.date, body: note.body }
      },
      // the message as it will read, not its Markdown
      show: (mail) => withPeople(mail.lang, { pt: 'Para', en: 'To' }, mail.to, `${mail.lang === 'en' ? 'Subject' : 'Assunto'}: ${mail.title}\n\n${mail.date ? `${mail.date}\n\n` : ''}${htmlText(mail.body)}`),
      people: 'to',
      async find({ connection, api, mark }) {
        const there = await draftOf(connection, api, mark)
        return there === null ? null : there ? { url: there } : {}
      },
      async run({ connection, api, payload, deliveryId, step }) {
        if (payload.to.some((a) => !ADDRESS.test(a))) throw new DeliveryError('bad_address', 'One of the addresses is not an email address.')
        const url = await step('draft', async () => {
          const made = await api.json<{ id?: string; webLink?: string }>(`${BASE}/me/messages`, {
            method: 'POST', headers: headers(connection),
            json: {
              subject: payload.title, body: { contentType: 'HTML', content: `${payload.date ? `<p>${escapeHtml(payload.date)}</p>` : ''}${markdownToHtml(payload.body)}` },
              toRecipients: payload.to.map((address) => ({ emailAddress: { address } })),
              singleValueExtendedProperties: [{ id: PROPERTY, value: deliveryId }],
            },
          })
          if (!made.id) throw new DeliveryError('bad_answer', 'Microsoft did not confirm the draft.', 'maybe')
          return made.webLink ?? ''
        })
        return url ? { url } : {}
      },
    })],
  },
} satisfies ProviderModule
