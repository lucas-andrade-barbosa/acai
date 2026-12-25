import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { aboutContract } from '@shared/contracts/about'
import { aboutModule } from '@main/modules/about/about'
import { redactLine, redactLog } from '@main/modules/about/redact'
import { defineModule } from '@main/core/module'
import notes from '@main/modules/notes'
import { testHost } from './helpers'

// the real `app` module needs Electron: these are two of its settings, and one of free text that must never show
const app = defineModule({
  id: 'app', setup: () => {},
  settings: { 'app.theme': z.enum(['system', 'light', 'dark']).default('system'), 'app.sidebarOpen': z.boolean().default(true), 'test.note': z.string().default('') },
})

const who = { home: 'C:\\Users\\Zuleide Prado', user: 'Zuleide Prado', host: 'PC-DA-ZULEIDE' }
const clean = (line: string) => redactLine(line, who)

describe('taking private things out of log lines', () => {
  it('removes email addresses, also inside addresses of pages', () => {
    for (const line of ['sent to fulano.tal+x@empresa-ficticia.com.br ok', 'owner=joão@exemplo.com', 'q fulano%40exemplo.com', '<maria@exemplo.org>'])
      expect(clean(line)).not.toMatch(/fulano|maria|joão|exemplo|empresa/)
  })
  it('keeps only the host of a URL', () => {
    expect(clean('GET https://zoe:senha123@api.exemplo.com/v1/contas/reuniao-secreta?code=abc123#frag failed')).toBe('GET https://api.exemplo.com/[…] failed')
    expect(clean('callback /oauth/return?code=abc123&state=xyz')).toBe('callback /oauth/return?[…]')
  })
  it('removes paths, the home folder, the user and the computer name', () => {
    for (const line of [
      `ENOENT: no such file or directory, open 'C:\\Users\\Zuleide Prado\\Documentos\\Fusão com a Acme.md'`,
      `{"path":"C:\\\\Users\\\\Zuleide Prado\\\\AppData\\\\Fusão com a Acme.md"}`,
      'could not read C:/Users/Zuleide Prado/Fusão com a Acme.md',
      'could not read /home/zuleide/Fusão com a Acme.md',
      'share \\\\servidor\\Zuleide Prado\\Fusão com a Acme.md',
      'by zuleide prado on pc-da-zuleide',
    ]) expect(clean(line), line).not.toMatch(/zuleide|acme|fusão|documentos/i)
    expect(clean('    at run (C:\\Users\\Zuleide Prado\\AppData\\Local\\Programs\\Acai\\resources\\app.asar\\out\\main\\index.js:12:5)')).toBe('    at run ([path]/app.asar\\out\\main\\index.js:12:5)')
    expect(clean('    at run (file:///C:/Users/Zuleide%20Prado/acai/out/main/index.js:12:5)')).toBe('    at run ([path]/out/main/index.js:12:5)')
  })
  it('also reads the doubled backslashes of logged JSON', () => {
    expect(clean('{"at":"C:\\\\apps\\\\resources\\\\app.asar\\\\out\\\\main\\\\index.js:3:4"}')).toContain('app.asar')
    expect(clean('{"at":"C:\\\\Users\\\\Zuleide Prado\\\\Acme.md"}')).not.toMatch(/Zuleide|Acme/)
  })
  it('removes keys and tokens', () => {
    for (const secret of ['sk-ant-api03-AbCdEf0123456789', 'xoxb-12345678-abcdefgh', 'ghp_abcdefghijklmnopqrstuvwxyz012345', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln', 'Zm9vYmFyMTIzNDU2Nzg5MGFiY2RlZmdo']) {
      expect(clean(`failed with ${secret} here`), secret).not.toContain(secret)
    }
    for (const line of ['Authorization: Bearer abc.def123', 'api_key=hunter2hunter', '{"refresh_token":"abc123"}', 'password: abacaxi']) {
      expect(clean(line), line).not.toMatch(/abc|hunter2|abacaxi/)
    }
  })
  it('does not take a message line for a stack frame, nor a one-word title for a code', () => {
    const lines = ['2026-01-01T10:00:00.000Z error [main] failed', '  at Reunião com Maria Souza', '    at run (out/main/index.js:12:5)', '    at async Promise.all (index 0)', '    at new Promise (<anonymous>)']
    expect(redactLog(lines, who)).toEqual([lines[0], '    […]', lines[2], '    […]', lines[4]])
    expect(clean('{"noteTitle":"demissao-joao","folder_name":"rescisao"}')).toBe('{"noteTitle":"[…]","folder_name":"[…]"}')
  })
  it('removes quoted text that could be a title or a name, and keeps ids and codes', () => {
    expect(clean('no speaker "Marcos" in "Reunião de diretoria"')).toBe('no speaker "[…]" in "[…]"')
    expect(clean('{"title":"planos","name":"ana"}')).toBe('{"title":"[…]","name":"[…]"}')
    expect(clean('bad value "Planejamento secreto')).not.toContain('secreto')
    for (const line of ['{"reason":"Conversa com Fulano","n":1}', `missing 'Almoço d'Ávila'`, '"Conversa com Fulano": not found', '{"a":"x","b":"Fulano Ávila"}'])
      expect(clean(line), line).not.toMatch(/Fulano|Ávila|Conversa|Almoço/)
    const useful = '2026-01-01T10:00:00.000Z info [main] ready {"version":"0.1.0","modules":6,"fake":false,"code":"ENOENT2","id":"0b9f8a52-1c1e-4a8e-9a55-1c2d3e4f5a6b","lang":"pt-BR"}'
    expect(clean(useful)).toBe(useful.replace('"ENOENT2"', '"[…]"'))
    const codes = '{"code":"ENOENT","error":"TypeError","reason":"digest_differs"}'
    expect(clean(codes)).toBe(codes)
  })
  it('keeps where in the app an error happened, and nothing that only looks like it', () => {
    const error = '2026-01-01T10:00:00.000Z error [x] failed {"kind":"TypeError","code":"ERR_SQLITE_ERROR","errcode":787,"at":["Recorder.keep index-C7x9aB12.js:10:5","new Host index.js:3:1","Object.<anonymous> index.js:3:1","index.js:7:2"],"cause":{"kind":"Error","at":[]}}'
    expect(clean(error)).toBe(error)
    for (const line of ['{"at":["Ana Souza index.js:1:2"]}', '{"at":["Ana sala:10:30"]}', '{"at":["Conversa com Ana.js:1:2"]}']) expect(clean(line), line).not.toMatch(/Ana/)
  })
  it('cuts very long lines without leaving half an address', () => {
    const out = clean(`${'palavra '.repeat(249)}maria@exemplo.com ${'x'.repeat(200_000)}`)
    expect(out.length).toBeLessThan(2100)
    expect(out).not.toContain('maria')
  })
  it('drops the rest of a multi-line message', () => {
    expect(redactLog(['2026-01-01T10:00:00.000Z error [x] failed Error: boom', 'Reunião com a Acme', 'mais texto', '    at f (node:internal/x:1:2)'], who))
      .toEqual(['2026-01-01T10:00:00.000Z error [x] failed Error: boom', '    […]', '    at f (node:internal/x:1:2)'])
  })
})

let t: ReturnType<typeof testHost>

describe('the diagnostics file', () => {
  afterEach(() => t.dispose())

  const start = (pick: (dir: string) => string | null, locked = false) => {
    let dir = ''
    const module = aboutModule((ctx) => {
      dir = ctx.paths.userData
      return {
        versions: () => ({ app: '0.1.0', electron: '45.0.0', os: 'Windows_NT 10.0 x64' }), modules: () => ['notes', 'about'],
        pickFile: async (name) => { expect(name).toBe('acai-diagnostico-2026-03-10.txt'); return pick(dir) }, who, now: () => Date.UTC(2026, 2, 10, 12),
      }
    })
    const privacy = defineModule({ id: 'privacy', setup: (ctx) => ctx.provide('privacy' as never, { locked: () => locked } as never) })
    t = testHost([app, notes, module, privacy])
    return t.client(aboutContract)
  }

  it('holds versions, counts and simple settings, and nothing personal', async () => {
    const api = start((dir) => join(dir, 'diag.txt'))
    t.host.db.run(`INSERT INTO notes (id, title, user_text, created_at, updated_at) VALUES ('n1', 'Fusão com a Acme', 'valor combinado', 1, 1)`)
    t.host.db.run(`INSERT INTO people (id, name, email, created_at) VALUES ('p1', 'Maria Planta', 'maria@exemplo.com', 1)`)
    t.host.secrets.set('ai.key', 'sk-planted-secret-000111')
    t.host.settings.set('app.theme', 'dark')
    t.host.settings.set('test.note', 'texto livre da Maria Planta')
    mkdirSync(join(t.dir, 'logs'), { recursive: true })
    const old = Array.from({ length: 600 }, (_v, i) => `2026-01-01T10:00:00.000Z info [x] line ${i}`)
    writeFileSync(join(t.dir, 'logs', 'main.log'), [...old, '2026-01-01T10:00:00.000Z error [x] maria@exemplo.com C:\\Users\\Zuleide Prado\\Acme.txt sk-planted-secret-000111'].join('\n') + '\n')
    expect(await api.saveDiagnostics()).toEqual({ saved: true })
    const text = readFileSync(join(t.dir, 'diag.txt'), 'utf8')
    for (const line of ['app: 0.1.0', 'electron: 45.0.0', 'modules: about, notes', 'notes: 1', 'people: 1', 'secrets: 1', 'app.theme: dark', 'app.sidebarOpen: true', 'line 599']) expect(text).toContain(line)
    for (const planted of ['maria', 'Maria', 'Acme', 'valor combinado', 'planted', 'Zuleide', 'texto livre', 'test.note']) expect(text, planted).not.toContain(planted)
    expect(text).not.toContain('line 100\n')
    expect(text.split('[log, last 500 lines]\n')[1]!.trimEnd().split('\n')).toHaveLength(500)
  })
  it('is not offered while the app is locked', async () => {
    const picked: string[] = []
    const api = start((dir) => { picked.push(dir); return join(dir, 'diag.txt') }, true)
    await expect(api.saveDiagnostics()).rejects.toMatchObject({ code: 'locked' })
    expect(picked).toEqual([])
  })
  it('writes nothing when the person gives up, and says when it cannot write', async () => {
    expect(await start(() => null).saveDiagnostics()).toEqual({ saved: false })
    await t.dispose()
    await expect(start((dir) => join(dir, 'no', 'such', 'folder.txt')).saveDiagnostics()).rejects.toMatchObject({ code: 'diagnostics_failed' })
  })
})
