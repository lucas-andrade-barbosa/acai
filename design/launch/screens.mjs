// Takes the pictures of the app that the launch art uses, and keeps them in `screens/`. The app runs as in its own tests: with ACAI_FAKE=1
// nothing is recorded and nobody is asked, in a folder of data made for this and deleted at the end. What is on the screens is in content.mjs.
// The windows are invisible and never take the focus.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { CHAT, FOLDERS, NOTE, OTHERS, TALK } from './content.mjs'

const wait = (ms) => new Promise((done) => setTimeout(done, ms))
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/** The demo notice stands in the first 40 pixels, with the window's buttons: every picture begins below them. */
const TOP = 40
/** Playwright's own screenshot leaves out the density asked for */
const picture = (out) => async (view, name, clip) => writeFileSync(join(out, `${name}.png`), Buffer.from((await view.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } })).data, 'base64'))

/** Puts the invented meetings where the app keeps its own. */
function fill(file) {
  const db = new DatabaseSync(file)
  const put = (table, row) => db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map((k) => `:${k}`).join(', ')})`).run(row)
  const people = {}, folders = {}, tags = {}, notes = {}, lines = TALK.map(() => randomUUID())
  const at0 = Date.parse(OTHERS.at(-1).at)
  for (const name of new Set([NOTE, ...OTHERS].flatMap((n) => n.people))) put('people', { id: people[name] = randomUUID(), name, created_at: at0 })
  FOLDERS.forEach((name, position) => put('folders', { id: folders[name] = randomUUID(), name, position, created_at: at0 }))
  for (const name of new Set([NOTE, ...OTHERS].flatMap((n) => n.tags))) put('tags', { id: tags[name] = randomUUID(), name })
  for (const n of [...OTHERS].reverse().concat(NOTE)) {
    const id = notes[n.title] = randomUUID(), at = Date.parse(n.at)
    const text = (words, from = []) => [{ type: 'text', text: from.length ? `${words} ` : words }, ...from.flatMap((k, i) => [...(i ? [{ type: 'text', text: ' ' }] : []), { type: 'text', text: clock(TALK[k][1]), marks: [{ type: 'link', attrs: { href: `acai:/note/${id}?panel=transcript&line=${lines[k]}` } }] }])]
    const content = []
    for (const [kind, words, from] of n.ai) {
      if (kind === 'h') { content.push({ type: 'heading', attrs: { level: 2 }, content: text(words) }); continue }
      const list = kind === 'todo' ? 'taskList' : 'bulletList', item = { type: kind === 'todo' ? 'taskItem' : 'listItem', ...(kind === 'todo' ? { attrs: { checked: false } } : {}), content: [{ type: 'paragraph', content: text(words, from) }] }
      if (content.at(-1)?.type === list) content.at(-1).content.push(item); else content.push({ type: list, content: [item] })
    }
    const mine = n.mine ? { user_doc: JSON.stringify({ type: 'doc', content: n.mine.map((l) => ({ type: 'paragraph', content: [{ type: 'text', text: l }] })) }), user_text: n.mine.join('\n') } : {}
    put('notes', { id, title: n.title, title_source: 'user', created_at: at, updated_at: at + 6e6, started_at: at, ended_at: at + 9.5e4, status: 'ready', ai_doc: JSON.stringify({ type: 'doc', content }), ai_text: n.ai.map((l) => l[1]).join('\n'), ...mine })
    for (const p of n.people) put('note_people', { note_id: id, person_id: people[p] })
    put('note_folders', { note_id: id, folder_id: folders[n.folder], added_at: at })
    for (const t of n.tags) put('note_tags', { note_id: id, tag_id: tags[t] })
  }
  TALK.forEach(([who, s, words], i) => put('segments', { id: lines[i], note_id: notes[NOTE.title], source: who ? 'system' : 'mic', speaker: who, voice: who && `n:${1 + NOTE.people.indexOf(who)}`, start_ms: s * 1000, end_ms: ((TALK[i + 1]?.[1] ?? s + 6) * 1000) - 600, text: words }))
  const thread = randomUUID(), asked = Date.parse(NOTE.at) + 36e5
  put('chat_threads', { id: thread, title: CHAT.title, scope: '{"kind":"all"}', created_at: asked, updated_at: asked })
  put('chat_messages', { id: randomUUID(), thread_id: thread, role: 'user', content: CHAT.question, created_at: asked })
  put('chat_messages', {
    id: randomUUID(), thread_id: thread, role: 'assistant', content: CHAT.answer.replace(/\[(\d)\]/g, '[$1](acai:/cite/$1)'), created_at: asked + 5000,
    citations: JSON.stringify(CHAT.sources.map(([title, line, quote]) => ({ noteId: notes[title], segmentId: line === null ? null : lines[line], startMs: line === null ? null : TALK[line][1] * 1000, quote: quote ?? TALK[line][2], segments: line === null ? [] : [lines[line]], at: 0 }))),
  })
  db.close()
  return { note: notes[NOTE.title], thread }
}

/** `app` is the folder of the app, already built, with its programs installed. */
export async function takeScreens(app, out) {
  const { _electron } = createRequire(join(app, 'package.json'))('@playwright/test')
  mkdirSync(out, { recursive: true })
  const save = picture(out)
  const data = mkdtempSync(join(tmpdir(), 'acai-launch-'))
  const { ACAI_ONBOARDING: _, ...env } = process.env
  const start = async () => {
    const run = await _electron.launch({ args: ['.', '--lang=en-US'], cwd: app, env: { ...env, ACAI_FAKE: '1', ACAI_BACKGROUND: '1', ACAI_USER_DATA: data } })
    await run.evaluate(({ app, BrowserWindow }) => {
      const hide = (w) => { w.setOpacity(0); w.setOpacity = () => {}; w.setIgnoreMouseEvents(true) }
      BrowserWindow.getAllWindows().forEach(hide)
      app.on('browser-window-created', (_e, w) => hide(w))
    })
    const page = await run.firstWindow()
    await page.getByRole('button', { name: 'New note' }).first().waitFor({ timeout: 45_000 })
    return { run, page }
  }
  let open
  try {
    open = await start()
    await open.run.close()
    const ids = fill(join(data, 'acai.sqlite'))
    open = await start()
    const { run, page } = open
    const view = await page.context().newCDPSession(page)
    const set = (key, value) => page.evaluate((s) => window.acai.invoke('app.setSetting', s), { key, value })
    const go = async (path, { width, height, scale = 2, theme = 'dark', sidebar = true }) => {
      await view.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false })
      await set('app.theme', theme); await set('app.sidebarOpen', true)
      // a note that is open holds back a reload
      await page.getByRole('button', { name: 'Home', exact: true }).click()
      await wait(300)
      await page.evaluate((to) => { window.location.hash = to }, path)
      await page.reload()
      await page.getByRole('main').waitFor()
      await set('app.sidebarOpen', sidebar)
      await wait(1200)
    }
    const shoot = async (name, { width, height }) => {
      await page.evaluate(() => document.activeElement?.blur?.())
      await save(view, name, { x: 0, y: TOP, width, height: height - TOP })
    }
    const take = async (name, path, o, before) => { await go(path, o); await before?.(); await wait(400); await shoot(name, o) }
    const main = page.getByRole('main')

    const size = { width: 900, height: TOP + 700 }
    await take('note', `/note/${ids.note}`, size)
    // the person's own few lines beside everything that was said
    await take('transcript', `/note/${ids.note}?view=mine&panel=transcript`, { ...size, sidebar: false })
    await take('chat', `/chat/${ids.thread}`, size, () => main.getByRole('button', { name: /sources/ }).click())
    await take('connections', '/connect', size, () => main.getByRole('button', { name: 'AI', exact: true }).click())
    // the notes' own column, as wide as it is beside the transcript
    await take('hero', `/note/${ids.note}?panel=transcript`, { width: 900, height: 900, scale: 3, sidebar: false })

    await takeWidget(run, page, ids.note, save, set)
  } finally {
    await open?.run.close().catch(() => {})
    rmSync(data, { recursive: true, force: true, maxRetries: 5 })
  }
}

/** The icon and its panel are windows of their own, over whatever is on the computer. */
async function takeWidget(run, page, noteId, save, set) {
  await set('app.theme', 'dark')
  // the demo's invented voices speak Portuguese: here they only hum, for the time to go on and the meter to move
  await run.evaluate(({ screen }) => {
    screen.getCursorScreenPoint = () => ({ x: -9999, y: -9999 })
    globalThis.acaiSound.advance = function (ms) {
      this.on?.frame({ side: 'system', atMs: this.position - this.opened, pcm: Int16Array.from({ length: 16 }, (_, i) => Math.round(9000 * Math.sin(i / 2))) })
      this.position += ms
    }
  })
  await page.evaluate((id) => window.acai.invoke('recording.start', { noteId: id }), noteId)
  const small = async (hash) => { for (let i = 0; i < 100; i++) { const w = run.windows().find((p) => p.url().endsWith(hash)); if (w) return w; await wait(200) } throw new Error(`${hash} did not open`) }
  const icon = await small('#/widget'), panel = await small('#/widget-panel')
  await icon.getByRole('button').click()
  await panel.getByRole('article').first().waitFor({ timeout: 20_000 })
  for (const [name, p, size] of [['widget-icon', icon, [44, 72]], ['widget-panel', panel, [292, 340]]]) {
    const view = await p.context().newCDPSession(p)
    await view.send('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 4, mobile: false })
    await wait(2500)
    // from the start of a line, not from the middle of one
    if (name === 'widget-panel') await p.getByRole('log').evaluate((el) => { el.scrollTop -= 9 })
    await wait(200)
    await view.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
    await save(view, name, { x: 0, y: 0, width: size[0], height: size[1] })
  }
  await page.evaluate(() => window.acai.invoke('recording.stop'))
}
