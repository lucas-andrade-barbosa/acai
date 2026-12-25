/**
 * Affinity, with the person's own API key: one note on the people, the company or the opportunity picked from what
 * the meeting's addresses found there.
 * https://developer.affinity.co/pages/external-api-v2/authentication (the key as a bearer token, in both versions)
 * https://developer.affinity.co/api-reference/2026-09-17/auth/get-current-user
 * https://developer.affinity.co/api-reference/2026-09-17/notes/create-a-note
 * https://api-docs.affinity.co/#search-for-persons, #search-for-organizations, #get-a-specific-opportunity
 * The people and companies are found with version 1: version 2 only finds by address in an endpoint marked BETA, which
 * may change without notice.
 */
import { AppError } from '@shared/contract'
import { markdownToDoc } from '@shared/doc'
import { companyDomain } from '@shared/mail'
import type { DocNode } from '@shared/types'
import { escapeHtml, htmlText, withPeople } from '../format'
import { forCrm } from '../note'
import { action, DeliveryError, type Api, type Choice, type Connection, type Fake, type ProviderModule } from '../provider'

const BASE = 'https://api.affinity.co'
/** without it, the version is whatever the key was created with */
const VERSION = '2026-09-17'
const headers = (c: Connection) => ({ authorization: `Bearer ${c.credentials.key}` })
const v2 = (c: Connection) => ({ ...headers(c), 'x-affinity-api-version': VERSION })

interface Person { id: number; type?: number; first_name?: string | null; last_name?: string | null; emails?: string[]; opportunity_ids?: number[] }
interface Company { id: number; name?: string; domain?: string | null; domains?: string[]; global?: boolean; opportunity_ids?: number[] }

/**
 * `type` of a colleague, who is a user there and not somebody the note is about. https://api-docs.affinity.co/, Person
 * Resource: "external | 0" (the default) and "internal | 1" (people on your team with Affinity accounts).
 */
const INTERNAL = 1
/** each one is a request of its own */
const OPPORTUNITIES = 30

const same = (a: string | null | undefined, b: string): boolean => a?.trim().toLowerCase() === b
const search = async <T>(connection: Connection, api: Api, kind: 'persons' | 'organizations', term: string): Promise<T[]> =>
  (await api.json<Record<string, T[] | undefined>>(`${BASE}/${kind}?${new URLSearchParams({ term, with_opportunities: 'true' })}`, { headers: headers(connection) }))[kind] ?? []

/** Where the note goes: ids the search found, and `to`, the address they were found by, for the history. */
interface Target { persons?: number[]; companies?: number[]; opportunities?: number[]; to: string }
const KINDS = ['persons', 'companies', 'opportunities'] as const
const choice = (label: string, target: Target): Choice => ({ value: JSON.stringify(target), label })

function target(value: string | undefined): Target | null {
  if (!value) return null
  try {
    const read = JSON.parse(value) as Target
    const ids = KINDS.flatMap((k) => read[k] ?? [])
    if (typeof read.to === 'string' && ids.length && ids.every((id) => Number.isSafeInteger(id) && id > 0)) return read
  } catch { /* below */ }
  throw new AppError('choose_again', 'Search again and choose where it goes.')
}

/** The HTML a note takes there: paragraphs, lists, bold, italics and links. Any other tag makes the request fail. */
function html(markdown: string): string {
  const inline = (nodes: DocNode[] = []): string => nodes.map((n) => {
    if (n.type === 'hardBreak') return '<br>'
    if (n.type !== 'text') return inline(n.content)
    return (n.marks ?? []).reduce((t, m) => {
      if (m.type === 'bold') return `<strong>${t}</strong>`
      if (m.type === 'italic') return `<em>${t}</em>`
      const href = String(m.attrs?.href ?? '')
      return m.type === 'link' && /^(https?:|mailto:)/i.test(href) ? `<a href="${escapeHtml(href)}">${t}</a>` : t
    }, escapeHtml(n.text ?? '').replace(/\n/g, '<br>'))
  }).join('')
  const item = (n: DocNode): string => {
    const [first, ...rest] = n.content ?? []
    const box = n.type === 'taskItem' ? (n.attrs?.checked ? '☑ ' : '☐ ') : ''
    return `<li>${box}${inline(first?.content)}${rest.map(block).join('')}</li>`
  }
  const block = (n: DocNode): string => {
    const items = n.content ?? []
    const start = Number(n.attrs?.start ?? 1)
    switch (n.type) {
      case 'heading': return `<p><strong>${inline(items)}</strong></p>`
      case 'orderedList':
        // a list that goes on from an earlier number cannot say so there: its numbers are written out
        return start === 1 ? `<ol>${items.map(item).join('')}</ol>`
          : items.map((i, k) => `<p>${start + k}. ${inline(i.content?.[0]?.content)}</p>${(i.content ?? []).slice(1).map(block).join('')}`).join('')
      case 'bulletList': case 'taskList': return `<ul>${items.map(item).join('')}</ul>`
      case 'blockquote': return items.map(block).join('')
      case 'table': return items.map((row) => `<p>${(row.content ?? []).map((c) => (c.content ?? []).map((p) => inline(p.content)).join(' / ')).join(' | ')}</p>`).join('')
      case 'image': return `<p>[🖼${n.attrs?.alt ? ` ${escapeHtml(String(n.attrs.alt))}` : ''}]</p>`
      case 'horizontalRule': return '<p>---</p>'
      default: return `<p>${inline(items)}</p>`
    }
  }
  return (markdownToDoc(markdown).content ?? []).map(block).join('')
}

const fake: Fake = ({ method, url, headers: h, body }) => {
  if (url.hostname !== 'api.affinity.co') return null
  if (!/^Bearer (af-|.{20,}$)/.test(h.authorization ?? '')) return { status: 401, json: { errors: [{ code: 'authentication', message: 'Your API key is invalid.' }] } }
  const term = url.searchParams.get('term') ?? ''
  if (method === 'GET' && url.pathname === '/v2/auth/whoami') {
    return { json: { tenant: { id: 5, name: 'Empresa Demo', subdomain: 'empresa-demo' }, user: { id: 1, firstName: 'Você', lastName: null, emailAddress: 'voce@empresa-demo.com.br' }, grant: { type: 'api-key', scopes: ['api'], createdAt: '2026-01-01T00:00:00Z' } } }
  }
  if (method === 'GET' && url.pathname === '/persons') {
    const [name = '', domain = ''] = term.split('@')
    if (domain === 'desconhecido.com.br') return { json: { persons: [], next_page_token: null } }
    return { json: { persons: [
      // the term may be only part of an address
      { id: 90, type: 0, first_name: 'Outra', last_name: 'Pessoa', primary_email: `x${term}`, emails: [`x${term}`], opportunity_ids: [] },
      { id: name === 'marina' ? 7 : 8, type: domain === 'empresa-demo.com.br' ? INTERNAL : 0, first_name: name, last_name: 'Demo', primary_email: term, emails: [term], opportunity_ids: [117] },
    ], next_page_token: null } }
  }
  if (method === 'GET' && url.pathname === '/organizations') {
    if (term === 'desconhecido.com.br') return { json: { organizations: [], next_page_token: null } }
    return { json: { organizations: [
      { id: 71, name: 'Parecida', domain: `x${term}`, domains: [`x${term}`], global: true, opportunity_ids: [] },
      { id: 70, name: 'Cliente Demo', domain: term, domains: [term], global: false, opportunity_ids: [117] },
    ], next_page_token: null } }
  }
  if (method === 'GET' && url.pathname === '/opportunities/117') return { json: { id: 117, name: 'Projeto Aurora', person_ids: [7], organization_ids: [70], list_entries: [] } }
  if (method === 'POST' && url.pathname === '/v2/notes') {
    const sent = JSON.parse(body) as { type?: string; content?: { html?: string } } & Partial<Record<(typeof KINDS)[number], { id: number }[]>>
    const tags = [...(sent.content?.html ?? '').matchAll(/<\/?([a-z0-9]+)([^>]*)>/g)]
    const good = sent.type === 'entities' && !!sent.content?.html && KINDS.some((k) => sent[k]?.length)
      && tags.every(([, tag, rest]) => /^(p|br|strong|em|u|ol|ul|li|span|a)$/.test(tag!) && (!rest || (tag === 'a' && /^ href="(https?:|mailto:)[^"]*"$/i.test(rest))))
    return good ? { status: 201, json: { id: 1, type: 'entities', content: sent.content, mentions: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: null } }
      : { status: 400, json: { errors: [{ code: 'bad-request', message: 'Invalid body' }] } }
  }
  return { status: 404, json: { errors: [{ code: 'not-found', message: 'Not found' }] } }
}

export default {
  fake,
  provider: {
    id: 'affinity', name: 'Affinity', category: 'crm',
    description: { pt: 'Anote a reunião nas pessoas, na empresa ou na oportunidade.', en: 'Note the meeting on the people, the company or the opportunity.' },
    helpUrl: 'https://support.affinity.co/s/article/How-to-Create-and-Manage-API-Keys',
    auth: { kind: 'fields', fields: [{ id: 'key', label: { pt: 'Chave de API', en: 'API key' }, type: 'secret' }] },
    async connect(connection, api) {
      const { tenant, user } = await api.json<{ tenant?: { id?: number; name?: string }; user?: { id?: number; emailAddress?: string } }>(`${BASE}/v2/auth/whoami`, { headers: v2(connection) })
      if (!tenant?.id || !user?.id) throw new DeliveryError('bad_answer', 'Affinity did not name the user.')
      // a note is written as this user, so another user of the same account is another connection
      const domain = companyDomain(user.emailAddress ?? '')
      const config: Record<string, string> = domain ? { domain } : {}
      return { account: tenant.name || 'Affinity', identity: `${tenant.id} ${user.id}`, config }
    },
    actions: [action({
      id: 'note', label: { pt: 'Anotar nas pessoas, na empresa ou na oportunidade', en: 'Add a note to the people, the company or the opportunity' },
      people: 'lookup',
      options: [{
        id: 'on', label: { pt: 'Onde anotar', en: 'Where the note goes' }, type: 'choice', perNote: true, search: 'people',
        async choices(connection, api, { emails, lang }) {
          const pt = lang !== 'en'
          const persons = new Map<number, { label: string; email: string }>()
          const companies = new Map<number, { label: string; domain: string }>()
          const linked = new Set<number>()
          const domains = new Set<string>()
          // the person's own company is not who the note is about, and a mail provider is nobody's company
          const ours = new Set([connection.config.domain])
          for (const address of emails) {
            const email = address.trim().toLowerCase()
            // the search also answers with addresses and names that only contain it
            const found = (await search<Person>(connection, api, 'persons', email)).filter((p) => p.emails?.some((e) => same(e, email)))
            const domain = companyDomain(email)
            if (found.some((p) => p.type === INTERNAL)) {
              if (domain) ours.add(domain)
              continue
            }
            for (const p of found) {
              const name = [p.first_name, p.last_name].filter(Boolean).join(' ')
              if (!persons.has(p.id)) persons.set(p.id, { label: name ? `${name} (${email})` : email, email })
              p.opportunity_ids?.forEach((id) => linked.add(id))
            }
            if (domain) domains.add(domain)
          }
          for (const domain of domains) {
            if (ours.has(domain)) continue
            const found = (await search<Company>(connection, api, 'organizations', domain)).filter((c) => [c.domain, ...(c.domains ?? [])].some((d) => same(d, domain)))
            // the search reaches Affinity's own directory too: the team's entry comes before the one everybody has
            const own = found.filter((c) => !c.global)
            for (const c of own.length ? own : found) {
              companies.set(c.id, { label: `${c.name || domain} (${domain})`, domain })
              c.opportunity_ids?.forEach((id) => linked.add(id))
            }
          }
          const named: { id: number; name: string }[] = []
          for (const id of [...linked].slice(0, OPPORTUNITIES)) {
            try {
              const { name } = await api.json<{ name?: string }>(`${BASE}/opportunities/${id}`, { headers: headers(connection) })
              named.push({ id, name: name || String(id) })
            } catch (e) {
              // on a list this user may not see
              if (!(e instanceof DeliveryError && (e.code === 'forbidden' || e.code === 'not_found'))) throw e
            }
          }
          const opportunities = named.map(({ id, name }) => {
            // two of one name are told apart by their numbers, in the list, the preview and the history
            const label = named.some((o) => o.id !== id && o.name === name) ? `${name.slice(0, 180)} (#${id})` : name.slice(0, 200)
            return choice(`${pt ? 'Oportunidade' : 'Opportunity'}: ${label}`, { opportunities: [id], to: label })
          })
          const everyone = [...persons]
          return [
            ...(everyone.length > 1 ? [choice(`${pt ? 'Todas as pessoas' : 'Everyone'}: ${everyone.map(([, p]) => p.label).join(', ')}`,
              { persons: everyone.map(([id]) => id), to: [...new Set(everyone.map(([, p]) => p.email))].join(', ').slice(0, 1000) })] : []),
            ...everyone.map(([id, p]) => choice(`${pt ? 'Pessoa' : 'Person'}: ${p.label}`, { persons: [id], to: p.email })),
            ...[...companies].map(([id, c]) => choice(`${pt ? 'Empresa' : 'Company'}: ${c.label}`, { companies: [id], to: c.domain })),
            ...opportunities,
          ]
        },
      }],
      compose(note, options) {
        const { lang, emails, more, title, date, body } = forCrm(note)
        const markdown = `${date}\n\n${body}`
        return { lang, emails, more, on: target(options.on), html: `<p><strong>${escapeHtml(title)}</strong></p>${html(markdown)}`, text: `${title}\n\n${htmlText(markdown)}` }
      },
      show: (p) => withPeople(p.lang, { pt: 'Endereços procurados', en: 'Addresses looked up' }, p.emails, p.text, p.more),
      async run({ connection, api, payload, step }) {
        const { on } = payload
        if (!on) throw new DeliveryError('choose_again', 'Search again and choose where it goes.')
        await step('note', async () => {
          const made = await api.json<{ id?: number }>(`${BASE}/v2/notes`, {
            method: 'POST', headers: v2(connection),
            json: { type: 'entities', content: { html: payload.html }, ...Object.fromEntries(KINDS.flatMap((k) => (on[k]?.length ? [[k, on[k].map((id) => ({ id }))]] : []))) },
          })
          if (!made.id) throw new DeliveryError('bad_answer', 'Affinity did not confirm the note.', 'maybe')
          return true
        }, on.to)
        return {}
      },
    })],
  },
} satisfies ProviderModule
