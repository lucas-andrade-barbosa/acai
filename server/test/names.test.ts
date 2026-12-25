import { expect, it } from 'vitest'
import { PASSWORD, testServer } from './helpers.ts'

it('isolates names, so that one written right to left does not reorder the page around it', async () => {
  const s = await testServer()
  try {
    const { id, owner } = await s.workspace('Acme \u202e', 'ana@example.com')
    const b = s.browser()
    await b.post('/login', { email: 'ana@example.com', password: PASSWORD })
    expect((await b.get('/')).text).toContain('<bdi>ana</bdi> · ana@example.com')
    const admin = (await b.get(`/admin/${id}`)).text
    expect(admin).toContain('<bdi>Acme </bdi></h1>')
    expect(admin).toContain('<th scope="row"><bdi>ana</bdi><br>')
    s.app.db.run("INSERT INTO user_groups (id, workspace_id, name, name_key, created_at) VALUES ('g', :id, :name, 'vendas', 1)", { id, name: 'Vendas \u202e' })
    const groups = (await b.get(`/admin/${id}`)).text
    expect(groups).toContain('<th scope="row"><bdi>Vendas </bdi></th>')
    expect(groups).toContain('<span class="sr">: <bdi>Vendas </bdi></span>')
    const bia = await s.join(id, 'bia@example.com', 'member')
    expect((await b.get(`/admin/${id}/members/${bia.user.id}/remove`)).text).toMatch(/<button class="danger">[^<\u202e]*Acme [^<\u202e]*<\/button>/)
    // no marks anywhere, the tab's title included
    expect(admin + groups).not.toContain('\u202e')
    // the folder pages too, whose folders and comments carry names
    const { token } = owner
    const folder = '11111111-1111-4111-8111-111111111111', note = '22222222-2222-4222-8222-222222222222'
    await s.api('PUT', `/api/v1/workspaces/${id}/folders/${folder}`, token, { name: 'Vendas \u202e', visibility: 'workspace', people: [], rev: 1 })
    await s.api('PUT', `/api/v1/folders/${folder}/notes/${note}`, token, { base: 0, title: 'Plano', userDoc: { type: 'doc', content: [] }, aiDoc: null, meetingAt: null, timeZone: null })
    await s.api('POST', `/api/v1/folders/${folder}/notes/${note}/comments`, token, { body: 'certo' })
    const list = (await b.get(`/folders/${folder}`)).text, page = (await b.get(`/folders/${folder}/${note}`)).text
    expect(list).toContain('<h1><bdi>Vendas </bdi></h1>')
    expect(list).toContain('Editada por <bdi>ana</bdi>')
    expect(page).toContain('Pasta <bdi>Vendas </bdi>')
    expect(page).toContain('<strong><bdi>ana</bdi></strong>')
    for (const text of [list, page]) expect(text).not.toContain('\u202e')
  } finally { await s.close() }
})
