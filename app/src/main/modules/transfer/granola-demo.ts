/** A stand-in for Granola's public API, for demo runs and tests. Everything in it is invented. */
import type { Http } from '../../lib/http'

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const owner = { name: 'Você', email: 'voce@empresa-demo.com.br' }
const marina = { name: 'Marina Alves', email: 'marina@cliente.com.br' }

export const DEMO_NOTES = [
  {
    id: 'not_DemoAurora0001', object: 'note', title: 'Alinhamento do projeto Aurora', owner, created_at: '2026-03-10T13:05:00Z', updated_at: '2026-03-10T14:00:00Z',
    attendees: [owner, marina], calendar_event: { invitees: [{ email: marina.email }, { email: 'rui@cliente.com.br' }], scheduled_start_time: '2026-03-10T13:00:00Z' },
    folder_membership: [{ id: 'fol_DemoClientes01', name: 'Aurora', parent_folder_id: 'fol_DemoClientes00' }],
    summary_markdown: '## Decisões\n\n- Começar em abril', summary_text: 'Começar em abril', private_notes_markdown: 'Marina prefere quinta.',
    transcript: [
      { speaker: { source: 'microphone', attribution: 'me' }, text: 'Podemos começar em abril?', start_time: '2026-03-10T13:00:05Z', end_time: '2026-03-10T13:00:08Z' },
      { speaker: { source: 'speaker', name: 'Marina Alves' }, text: 'Podemos.', start_time: '2026-03-10T13:00:09Z', end_time: '2026-03-10T13:00:10Z' },
    ],
  },
  {
    id: 'not_DemoRetro00002', object: 'note', title: 'Retrospectiva de março', owner, created_at: '2026-03-31T19:00:00Z', updated_at: '2026-03-31T20:00:00Z',
    attendees: [owner], calendar_event: null, folder_membership: [], summary_markdown: null, summary_text: 'Menos reuniões às sextas.', private_notes_markdown: null, transcript: [],
  },
]
const FOLDERS = [{ id: 'fol_DemoClientes00', name: 'Clientes', parent_folder_id: null }, { id: 'fol_DemoClientes01', name: 'Aurora', parent_folder_id: 'fol_DemoClientes00' }]

export const demoGranola: Http = async (url, init) => {
  const { pathname } = new URL(url)
  if (!/^Bearer grn_/.test(new Headers(init?.headers).get('authorization') ?? '')) return json({ code: 'INVALID_API_KEY' }, 401)
  if (pathname === '/v1/notes') return json({ notes: DEMO_NOTES.map(({ id, title, owner: o, created_at }) => ({ id, title, owner: o, created_at })), hasMore: false, cursor: null })
  if (pathname === '/v1/folders') return json({ folders: FOLDERS, hasMore: false, cursor: null })
  const found = DEMO_NOTES.find((n) => pathname === `/v1/notes/${n.id}`)
  return found ? json(found) : json({ code: 'NOTE_NOT_FOUND' }, 404)
}
