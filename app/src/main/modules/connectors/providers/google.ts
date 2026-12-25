/**
 * Google Docs (through Drive) and Gmail drafts, with the person's own OAuth client. Nothing is ever emailed: a draft
 * is left for them to read and send.
 * https://developers.google.com/workspace/drive/api/guides/manage-uploads
 * https://developers.google.com/workspace/gmail/api/guides/drafts
 */
import { randomBytes } from 'node:crypto'
import { escapeHtml, markdownToHtml, withPeople } from '../format'
import { action, DeliveryError, type Api, type Auth, type Connection, type Fake, type ProviderModule } from '../provider'

const DRIVE = 'https://www.googleapis.com/drive/v3'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files'
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me'
const FOLDER = 'application/vnd.google-apps.folder'

const auth = (scope: string): Auth => ({
  kind: 'oauth', client: 'google',
  config: ({ clientId, clientSecret }) => ({
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token', clientId, clientSecret,
    scopes: [`https://www.googleapis.com/auth/${scope}`], authParams: { access_type: 'offline', prompt: 'consent' },
  }),
})
const headers = (c: Connection) => ({ authorization: `Bearer ${c.credentials.accessToken}` })

/** The folder by that name that Açaí made earlier, or a new one: it cannot see any other. */
async function folderId(connection: Connection, api: Api, name: string): Promise<string> {
  const q = `name = '${name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' and mimeType = '${FOLDER}' and trashed = false`
  const found = await api.json<{ files?: { id: string }[] }>(`${DRIVE}/files?${new URLSearchParams({ q, fields: 'files(id)', pageSize: '1' })}`, { headers: headers(connection) })
  if (found.files?.[0]) return found.files[0].id
  return (await api.json<{ id: string }>(`${DRIVE}/files`, { method: 'POST', headers: headers(connection), json: { name, mimeType: FOLDER } })).id
}

const fakeDrive: Fake = ({ method, url, headers: h, body }) => {
  if (url.hostname !== 'www.googleapis.com' || !/^(\/upload)?\/drive\//.test(url.pathname)) return null
  if (!/^Bearer .+/.test(h.authorization ?? '')) return { status: 401, json: { error: { message: 'Invalid Credentials' } } }
  if (method === 'GET' && url.pathname === '/drive/v3/about') return { json: { user: { emailAddress: 'voce@empresa-demo.com.br' } } }
  if (method === 'GET' && url.pathname === '/drive/v3/files') return { json: { files: [] } }
  if (method === 'POST' && url.pathname === '/drive/v3/files') return { json: { id: 'folder-1' } }
  if (method === 'POST' && url.pathname === '/upload/drive/v3/files' && url.searchParams.get('uploadType') === 'multipart' && h['content-type']?.startsWith('multipart/related; boundary=') && body.includes('application/vnd.google-apps.document')) {
    return { json: { id: 'doc-1', webViewLink: 'https://docs.google.com/document/d/doc-1/edit' } }
  }
  return { status: 400, json: { error: { message: 'Bad Request' } } }
}

const fakeGmail: Fake = ({ method, url, headers: h, body }) => {
  if (url.hostname !== 'gmail.googleapis.com') return null
  if (!/^Bearer .+/.test(h.authorization ?? '')) return { status: 401, json: { error: { message: 'Invalid Credentials' } } }
  if (method === 'GET' && url.pathname === '/gmail/v1/users/me/profile') return { json: { emailAddress: 'voce@empresa-demo.com.br' } }
  if (method === 'POST' && url.pathname === '/gmail/v1/users/me/drafts' && /^[\w-]+$/.test((JSON.parse(body) as { message?: { raw?: string } }).message?.raw ?? '')) return { json: { id: 'draft-1' } }
  return { status: 400, json: { error: { message: 'Bad Request' } } }
}

/** A header value: anything beyond plain ASCII is encoded, and line breaks cannot add headers. */
const header = (s: string): string => {
  const line = s.replace(/[\r\n]+/g, ' ')
  if (/^[\x20-\x7e]*$/.test(line)) return line
  // encoded words are short, and never split a character
  const words: string[] = ['']
  for (const c of line) { if (Buffer.byteLength(words.at(-1)! + c) > 42) words.push(''); words[words.length - 1] += c }
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString('base64')}?=`).join('\r\n ')
}
const ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/

export function draft(note: { title: string; date: string; body: string }, to: string[]): string {
  const html = `${note.date ? `<p>${escapeHtml(note.date)}</p>` : ''}${markdownToHtml(note.body)}`
  return [
    ...(to.length ? [`To: ${to.join(', ')}`] : []),
    `Subject: ${header(note.title)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(html).toString('base64').replace(/.{76}/g, '$&\r\n'),
  ].join('\r\n')
}

export default [
  {
    fake: fakeDrive,
    provider: {
      id: 'google-docs', name: 'Google Docs', category: 'docs',
      description: { pt: 'Crie um documento no seu Google Drive.', en: 'Create a document in your Google Drive.' },
      helpUrl: 'https://console.cloud.google.com/auth/clients',
      auth: auth('drive.file'),
      async connect(connection, api) {
        const about = await api.json<{ user?: { emailAddress?: string } }>(`${DRIVE}/about?fields=user(emailAddress)`, { headers: headers(connection) })
        const account = about.user?.emailAddress ?? 'Google Drive'
        return { account, identity: account.toLowerCase() }
      },
      actions: [action({
        id: 'document', label: { pt: 'Criar documento', en: 'Create a document' },
        options: [{ id: 'folder', label: { pt: 'Pasta (criada pelo Açaí)', en: 'Folder (made by Açaí)' }, type: 'text', optional: true, placeholder: 'Reuniões' }],
        compose: (note) => ({ name: note.title, markdown: `# ${note.title}\n\n*${note.date}*\n\n${note.body}` }),
        show: (document) => document.markdown,
        async run({ connection, api, payload, options, step }) {
          const parent = options.folder ? await step('folder', () => folderId(connection, api, options.folder!)) : ''
          const url = await step('document', async () => {
            const boundary = `acai-${randomBytes(12).toString('hex')}`
            const metadata = { name: payload.name, mimeType: 'application/vnd.google-apps.document', ...(parent ? { parents: [parent] } : {}) }
            const file = await api.json<{ id?: string; webViewLink?: string }>(`${UPLOAD}?uploadType=multipart&fields=id,webViewLink`, {
              method: 'POST', headers: { ...headers(connection), 'content-type': `multipart/related; boundary=${boundary}` },
              body: `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\ncontent-type: text/markdown; charset=UTF-8\r\n\r\n${payload.markdown}\r\n--${boundary}--`,
            })
            if (!file.id) throw new DeliveryError('bad_answer', 'Google did not confirm the document.', 'maybe')
            return file.webViewLink ?? ''
          })
          return url ? { url } : {}
        },
      })],
    },
  },
  {
    fake: fakeGmail,
    provider: {
      id: 'gmail', name: 'Gmail', category: 'mail',
      description: { pt: 'Deixe um rascunho de acompanhamento pronto para você revisar.', en: 'Leave a follow-up draft ready for you to review.' },
      helpUrl: 'https://console.cloud.google.com/auth/clients',
      auth: auth('gmail.compose'),
      async connect(connection, api) {
        const me = await api.json<{ emailAddress?: string }>(`${GMAIL}/profile`, { headers: headers(connection) })
        const account = me.emailAddress ?? 'Gmail'
        return { account, identity: account.toLowerCase() }
      },
      actions: [action({
        id: 'draft', label: { pt: 'Criar rascunho (não envia)', en: 'Create a draft (does not send)' },
        takesText: 'draft',
        options: [{ id: 'to', label: { pt: 'Para (em branco: os participantes)', en: 'To (blank: the people in the meeting)' }, type: 'text', optional: true, perNote: true }],
        people: 'to',
        compose(note, options) {
          const typed = (options.to ?? '').split(/[,;\s]+/).filter(Boolean)
          const to = typed.length ? typed : note.attendees.map((a) => a.email).filter((a) => ADDRESS.test(a))
          return { lang: note.lang, to, title: note.title, date: note.date, body: note.body }
        },
        show: (mail) => withPeople(mail.lang, { pt: 'Para', en: 'To' }, mail.to, [`# ${mail.title}`, ...(mail.date ? [mail.date] : []), '', mail.body].join('\n')),
        async run({ connection, api, payload, step }) {
          if (payload.to.some((a) => !ADDRESS.test(a))) throw new DeliveryError('bad_address', 'One of the addresses is not an email address.')
          await step('draft', async () => {
            const made = await api.json<{ id?: string }>(`${GMAIL}/drafts`, {
              method: 'POST', headers: headers(connection), json: { message: { raw: Buffer.from(draft(payload, payload.to)).toString('base64url') } },
            })
            if (!made.id) throw new DeliveryError('bad_answer', 'Gmail did not confirm the draft.', 'maybe')
            return made.id
          })
          return { url: 'https://mail.google.com/mail/#drafts' }
        },
      })],
    },
  },
] satisfies ProviderModule[]
