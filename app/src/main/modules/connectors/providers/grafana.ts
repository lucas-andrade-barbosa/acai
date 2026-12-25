/**
 * Grafana, on its cloud or on the person's own server, with a service account token: the meeting as an annotation on
 * its charts, over the time it took.
 * https://grafana.com/docs/grafana/latest/developer-resources/api-reference/http-api/api-legacy/
 *   annotations: Create Annotation, Find Annotations (by `tags`). Without a dashboard it belongs to the organization
 *   org: Get current Organization; folder_dashboard_search: Search folders and dashboards
 * The annotations API that replaces this one is off by default on people's own servers, so it is not used yet.
 */
import { escapeHtml, htmlText, markdownToHtml, truncate } from '../format'
import { action, DeliveryError, type Api, type Connection, type Fake, type ProviderModule } from '../provider'

const headers = (c: Connection) => ({ authorization: `Bearer ${c.credentials.token}` })
/** The address of the server, which may live under a path, without what comes along when it is copied from a browser. */
function base(c: Connection): string {
  const url = new URL(c.credentials.url!)
  return `${url.origin}${url.pathname.replace(/\/(d\/|dashboards(\/|$)).*$/, '').replace(/\/+$/, '')}`
}

interface Dashboard { uid: string; title: string; folderTitle?: string }
const dashboards = (c: Connection, api: Api, query: Record<string, string>): Promise<Dashboard[]> =>
  api.json(`${base(c)}/api/search?${new URLSearchParams({ type: 'dash-db', ...query })}`, { headers: headers(c) })

const TAG = 'acai'
/** how a try whose answer was lost is recognised */
const mark = (delivery: string): string => `${TAG}-${delivery}`
/** It opens in a small box over a chart, and some databases hold 64 KB there. */
const BODY_MAX = 10_000

const page = (c: Connection, dashboard: string | undefined): { url?: string } => (dashboard ? { url: `${base(c)}/d/${encodeURIComponent(dashboard)}` } : {})

const known: Dashboard & Record<string, unknown> = { id: 1, uid: 'cIBgcSjkk', title: 'Production Overview', url: '/d/cIBgcSjkk/production-overview', type: 'dash-db', folderTitle: 'Folder' }
const made: { dashboardUID?: string; tags: string[] }[] = []
const fake: Fake = ({ method, url, headers: h, body }) => {
  const call = /\/api\/(org|search|annotations)\/?$/.exec(url.pathname)?.[1]
  if (!call) return null
  if (!/^Bearer glsa_/.test(h.authorization ?? '')) return { status: 401, json: { message: 'Invalid API key' } }
  if (call === 'org') return { json: { id: 1, name: 'Main Org.' } }
  if (call === 'search') {
    const wanted = url.searchParams.getAll('dashboardUIDs')
    return { json: !wanted.length || wanted.includes(known.uid) ? [known] : [] }
  }
  if (method === 'GET') {
    const tags = url.searchParams.getAll('tags'), dashboard = url.searchParams.get('dashboardUID')
    return { json: made.filter((a) => tags.every((t) => a.tags.includes(t)) && (!dashboard || a.dashboardUID === dashboard)) }
  }
  const sent = JSON.parse(body) as { text?: string; tags?: string[]; dashboardUID?: string }
  if (!sent.text) return { status: 400, json: { message: 'Failed to save annotation' } }
  // like the real one, up to 12.0: a dashboard it does not know is ignored, and the whole organization gets it
  made.push({ tags: sent.tags ?? [], ...(sent.dashboardUID === known.uid ? { dashboardUID: known.uid } : {}) })
  return { json: { message: 'Annotation added', id: made.length } }
}

export default {
  fake,
  provider: {
    id: 'grafana', name: 'Grafana', category: 'automation',
    description: { pt: 'Marque a reunião nos gráficos como uma anotação, no horário em que aconteceu.', en: 'Mark the meeting on your charts as an annotation, at the time it happened.' },
    helpUrl: 'https://grafana.com/docs/grafana/latest/administration/service-accounts/',
    auth: {
      kind: 'fields', fields: [
        { id: 'url', label: { pt: 'Endereço do Grafana', en: 'Grafana address' }, type: 'url', placeholder: 'https://empresa.grafana.net' },
        { id: 'token', label: { pt: 'Token da conta de serviço (papel Editor)', en: 'Service account token (Editor role)' }, type: 'secret', placeholder: 'glsa_…' },
      ],
    },
    async connect(connection, api) {
      const org = await api.json<{ id?: number; name?: string }>(`${base(connection)}/api/org/`, { headers: headers(connection) })
      if (!org.id) throw new DeliveryError('bad_answer', 'Grafana did not name the organization.')
      return { account: `${org.name || org.id} (${new URL(base(connection)).host})`, identity: `${base(connection)} ${org.id}` }
    },
    actions: [action({
      id: 'annotation', label: { pt: 'Criar anotação', en: 'Create an annotation' },
      options: [{
        id: 'dashboard', label: { pt: 'Dashboard (em branco: a organização toda)', en: 'Dashboard (blank: the whole organization)' }, type: 'choice', optional: true,
        async choices(connection, api) {
          return (await dashboards(connection, api, { limit: '5000' })).map((d) => ({ value: d.uid, label: d.folderTitle ? `${d.folderTitle} / ${d.title}` : d.title }))
        },
      }],
      compose(note, options) {
        // the same moment as `date`
        const time = note.startedAt ?? note.event?.startsAt ?? note.createdAt
        const end = note.startedAt ? note.endedAt : note.event?.endsAt
        return { lang: note.lang, title: note.title, date: note.date, body: truncate(note.body, BODY_MAX), time, timeEnd: end && end > time ? end : null, dashboard: options.dashboard ?? null }
      },
      show(p) {
        const until = p.timeEnd ? ` - ${new Date(p.timeEnd).toLocaleTimeString(p.lang, { timeStyle: 'short' })}` : ''
        const where = p.lang === 'en'
          ? p.dashboard ? 'Seen by whoever can open the chosen dashboard.' : `Seen in the whole organization, on dashboards that show annotations tagged “${TAG}”.`
          : p.dashboard ? 'Visível para quem abre o dashboard escolhido.' : `Visível na organização toda, nos dashboards que mostram anotações com a etiqueta “${TAG}”.`
        const tags = p.lang === 'en' ? `Tags: ${TAG} and a reference of this send` : `Etiquetas: ${TAG} e uma referência deste envio`
        return `${where}\n${tags}\n\n${p.title}\n${p.date}${until}\n\n${htmlText(p.body)}`
      },
      async find({ connection, api, options, mark: delivery }) {
        const query = new URLSearchParams({ tags: mark(delivery), limit: '1', ...(options.dashboard ? { dashboardUID: options.dashboard } : {}) })
        const found = await api.json<unknown[]>(`${base(connection)}/api/annotations?${query}`, { headers: headers(connection) })
        return found.length ? page(connection, options.dashboard) : null
      },
      async run({ connection, api, payload: p, deliveryId }) {
        // Grafana does not refuse a dashboard that is gone: it would show the note to the whole organization
        if (p.dashboard && !(await dashboards(connection, api, { dashboardUIDs: p.dashboard })).some((d) => d.uid === p.dashboard)) {
          throw new DeliveryError('not_found', 'The dashboard no longer exists, or the token cannot see it.')
        }
        const { id } = await api.json<{ id?: number }>(`${base(connection)}/api/annotations`, {
          method: 'POST', headers: headers(connection),
          json: {
            ...(p.dashboard ? { dashboardUID: p.dashboard } : {}),
            time: p.time, ...(p.timeEnd ? { timeEnd: p.timeEnd } : {}),
            tags: [TAG, mark(deliveryId)],
            // Grafana shows the text as HTML: as typed, its lines would run together and what follows a "<" would vanish
            text: `<strong>${escapeHtml(p.title)}</strong><br>${escapeHtml(p.date)}${markdownToHtml(p.body)}`,
          },
        })
        if (!id) throw new DeliveryError('bad_answer', 'Grafana did not confirm the annotation.', 'maybe')
        return page(connection, p.dashboard ?? undefined)
      },
    })],
  },
} satisfies ProviderModule
