import { afterEach, describe, expect, it } from 'vitest'
import { aiContract } from '@shared/contracts/ai'
import { docToMarkdown } from '@shared/doc'
import aiModule from '@main/modules/ai'
import { createMask } from '@main/modules/privacy/mask'
import { defineModule } from '@main/core/module'
import type { AiTool } from '@main/services'
import { fakeAiServer } from './fakes/ai-server'
import { testHost } from './helpers'

// every number here is invented; the CPF and card ones only have to pass their check digits
const CPF = '529.982.247-25'
const CARD = '4111 1111 1111 1111'
const PHONE = '(11) 91234-5678'
const EMAIL = 'maria.silva@exemplo.com.br'

describe('masking', () => {
  const hidden = (text: string): string => createMask().hide(text)

  it('hides what is written with digits, in the ways people write it', () => {
    for (const cpf of [CPF, '52998224725', '529 982 247 25', '529.982.247 - 25']) expect(hidden(`o cpf é ${cpf}.`), cpf).toBe('o cpf é [CPF_1].')
    // written as a CPF but typed or heard wrong: still not to be sent
    expect(hidden('123.456.789-00')).toBe('[CPF_1]')
    for (const card of [CARD, '4111-1111-1111-1111', '4111111111111111', '3782 822463 10005']) expect(hidden(`cartão ${card}`), card).toBe('cartão [CARD_1]')
    for (const phone of [PHONE, '(11) 1234-5678', '11 91234-5678', '11 9 1234 5678', '11912345678', '91234-5678', '3123-4567', '+55 11 91234-5678', '+1 (415) 555-0132']) expect(hidden(`ligue ${phone} hoje`), phone).toBe('ligue [PHONE_1] hoje')
    expect(hidden(`escreva para ${EMAIL}, por favor`)).toBe('escreva para [EMAIL_1], por favor')
  })

  it('hides the other common ways of writing them', () => {
    for (const cpf of ['529-982-247-25', '529, 982, 247, 25', '5 2 9 9 8 2 2 4 7 2 5']) expect(hidden(`cpf ${cpf} dela`), cpf).toBe('cpf [CPF_1] dela')
    for (const phone of ['11 3123 4567', '1131234567', '91234 5678', '912345678', '5511912345678', '551131234567', '11.91234.5678']) expect(hidden(`ligue ${phone} hoje`), phone).toBe('ligue [PHONE_1] hoje')
    expect(hidden('ligue 1 1 9 1 2 3 4 5 6 7 8 hoje')).toBe('ligue [PHONE_1] hoje')
    for (const card of ['4111.1111.1111.1111', '4 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1']) expect(hidden(`cartão ${card}`), card).toBe('cartão [CARD_1]')
  })

  it('hides numbers written without a dash, toll-free ones and groups of three', () => {
    for (const phone of ['3123 4567', '0800 123 4567', '08001234567', '11 912 345 678']) expect(hidden(`ligue ${phone} hoje`), phone).toBe('ligue [PHONE_1] hoje')
    // a word that only ends like the name of a record guards nothing
    expect(hidden('conf 1131234567')).toBe('conf [PHONE_1]')
  })

  it('leaves record numbers and counts of people written like telephones', () => {
    for (const text of ['pedido 1131234567', 'NF 5500-1234', 'nota fiscal 5500-1234', 'SKU 912345678', 'protocolo: 551131234567', '2550-3150 pessoas', 'as turmas 3000 4000']) expect(hidden(text), text).toBe(text)
  })

  // one test each, so that none hides behind another that fails first
  it.each([
    ['pedido 11912345678', 'pedido [PHONE_1]'], ['Nota: 5511912345678', 'Nota: [PHONE_1]'], ['nota: 91234-5678', 'nota: [PHONE_1]'],
  ])('hides the telephone in "%s"', (text, out) => expect(hidden(text)).toBe(out))

  it('leaves an order or invoice number that cannot be a telephone', () => {
    for (const text of ['pedido 11812345678', 'pedido 20261234567', 'NF 000123456', 'nota fiscal 123456']) expect(hidden(text), text).toBe(text)
  })

  it('hides when in doubt', () => {
    // a mobile with its area code, whatever comes before it
    for (const [text, out] of [
      ['chamado 11912345678', 'chamado [PHONE_1]'],
      ['NF 11912345678', 'NF [PHONE_1]'],
      // "nota" and "código" are ordinary words
      ['código 3123-4567', 'código [PHONE_1]'],
      // a record name or a unit on another line says nothing about the number
      ['pedido\n1131234567', 'pedido\n[PHONE_1]'], ['3123-4567\nUsuários novos', '[PHONE_1]\nUsuários novos'],
      ['ligue 91234-5678 acessos liberados', 'ligue [PHONE_1] acessos liberados'], ['ligue 3123-4567 usuários', 'ligue [PHONE_1] usuários'],
    ]) expect(hidden(text!), text).toBe(out)
  })

  it('tells amounts, periods and record numbers from telephones', () => {
    for (const text of [
      'entre R$ 3000-4000 por mês', 'de 3000-4000 pessoas', 'as metas 2100-2200', 'cresceu +10.500.000', 'o protocolo 2345-6789', 'pedido nº 2345-6789', 'contrato: 91234-5678', 'R$ 2345-6789', 'uns 2345-6789 reais',
    ]) expect(hidden(text), text).toBe(text)
  })

  it('does not take what is written like a marker for one of its own', () => {
    const mask = createMask()
    const template = mask.hide('CPF: [CPF_1] e [cpf_2]')
    const person = mask.hide(`Ana, ${CPF}`)
    expect(mask.show(template)).toBe('CPF: [CPF_1] e [cpf_2]')
    expect(mask.show(person)).toBe(`Ana, ${CPF}`)
    expect(template).not.toContain(person.slice(person.indexOf('[')))
  })

  it('knows its markers when the model rewrites them', () => {
    const mask = createMask()
    mask.hide(`${CPF} ${EMAIL}`)
    expect(mask.show(String.raw`\[CPF\_1\]`)).toBe(CPF)
    expect(mask.show('[cpf_1] e [ EMAIL_1 ]')).toBe(`${CPF} e ${EMAIL}`)
    expect(mask.show('[CPF_1, EMAIL_1]')).toBe(`${CPF}, ${EMAIL}`)
    expect(mask.show('[CPF_1, EMAIL_9]')).toBe('[CPF_1, EMAIL_9]')
    for (const written of [String.raw`\[CPF\_1\]`, '[cpf_1]', '[CPF_1, EMAIL_1]']) {
      let got = ''
      const stream = mask.stream((t) => { got += t })
      for (const c of `a ${written} b`) stream.push(c)
      stream.end()
      expect(got, written).toBe(`a ${mask.show(written)} b`)
    }
  })

  it('finds a value whose signs Markdown escaped, and leaves nothing of it behind', () => {
    const mask = createMask()
    for (const [written, value, kind] of [
      [String.raw`joao\_da\_silva@exemplo.com.br`, 'joao_da_silva@exemplo.com.br', 'EMAIL'], [String.raw`\_joao\_@exemplo\.com`, '_joao_@exemplo.com', 'EMAIL'], [String.raw`joao\+notas\@exemplo\-novo.com`, 'joao+notas@exemplo-novo.com', 'EMAIL'],
      [String.raw`529\.982\.247\-25`, CPF, 'CPF'], [String.raw`4111\-1111\-1111\-1111`, '4111-1111-1111-1111', 'CARD'],
      [String.raw`\(11\) 91234\-5678`, PHONE, 'PHONE'], [String.raw`\+55 11 91234\-5678`, '+55 11 91234-5678', 'PHONE'],
    ] as const) {
      const around = (a: string, b: string): string => String.raw`- \*fale\* com ${a}, C:\a \_já\_, ou ${b}\!`
      const out = mask.hide(around(written, value)), marker = /\[[A-Z]+_\d+\]/.exec(out)?.[0] ?? ''
      expect(marker, written).toContain(kind)
      // written both ways, it is one value
      expect(out, written).toBe(around(marker, marker))
      expect(mask.show(out), written).toBe(around(value, value))
    }
    // a backslash that is itself escaped escapes nothing
    expect(hidden(String.raw`\\joao\_da@exemplo.com`)).toBe(String.raw`\\[EMAIL_1]`)
    expect(hidden(String.raw`o período 2024\-2025, R\$ 3000\-4000`)).toBe(String.raw`o período 2024\-2025, R\$ 3000\-4000`)
  })

  it('stays quick on a long text of numbers', () => {
    const text = '1 2 3 4 5 6 7 8 9 0 R$ 12.345,67 em 23/12; [nota] '.repeat(8_000)
    for (const written of [text, text.replace(/[.;[\]]/g, '\\$&')]) {
      const start = performance.now()
      createMask().hide(written)
      expect(performance.now() - start).toBeLessThan(3_000)
    }
  })

  it('leaves ordinary numbers alone', () => {
    for (const text of [
      'reunião em 23/12/2026 às 14:30', 'o período 2024-2025', 'R$ 1.234.567,89 no orçamento', 'pedido 12345678901', 'são 1500 usuários e 30000 acessos',
      'criado em 1798000000000', 'versão 1.2.3', 'o código ABC52998224725', 'de 10 a 20 por cento', 'CEP 01310-100',
    ]) expect(hidden(text), text).toBe(text)
  })

  it('gives each value one marker and puts them back', () => {
    const mask = createMask()
    const text = `${CPF}, ${EMAIL}, de novo ${CPF} e outro 111.444.777-35`
    const out = mask.hide(text)
    expect(out).toBe('[CPF_1], [EMAIL_1], de novo [CPF_1] e outro [CPF_2]')
    expect(mask.show(out)).toBe(text)
    expect(mask.showAll({ a: ['[EMAIL_1]', 2, null], b: { c: '[CPF_2]' } })).toEqual({ a: [EMAIL, 2, null], b: { c: '111.444.777-35' } })
    // a marker it never made is left as it is
    expect(mask.show('[PHONE_7] [x]')).toBe('[PHONE_7] [x]')
  })

  it('holds back the escape of a marker even after other brackets', () => {
    const mask = createMask()
    mask.hide(EMAIL)
    let got = ''
    const stream = mask.stream((t) => { got += t })
    for (const piece of ['[x] para ' + String.fromCharCode(92), String.raw`[EMAIL\_1\] e C:` + String.fromCharCode(92), 'temp']) stream.push(piece)
    stream.end()
    expect(got).toBe(`[x] para ${EMAIL} e C:${String.fromCharCode(92)}temp`)
  })

  it('puts values back into text that arrives a character at a time', () => {
    const mask = createMask()
    const out = mask.hide(`cpf ${CPF}`)
    let got = ''
    const stream = mask.stream((t) => { got += t })
    for (const c of `[x] ${out} [CPF`) stream.push(c)
    expect(got).toBe(`[x] cpf ${CPF} `)
    stream.end()
    expect(got).toBe(`[x] cpf ${CPF} [CPF`)
  })
})

describe('what an AI service receives', () => {
  let t: ReturnType<typeof testHost>
  let server: Awaited<ReturnType<typeof fakeAiServer>>
  afterEach(async () => { await t.dispose(); await server.close() })

  async function setup(on: boolean, script: Parameters<typeof fakeAiServer>[0]) {
    t = testHost([aiModule, defineModule({ id: 'privacy', setup(ctx) { ctx.provide('privacy', { locked: () => false, mask: () => (on ? createMask() : null), markers: createMask }) } })])
    await t.host.start()
    server = await fakeAiServer(script)
    t.host.settings.set('ai.urls', { openai: server.url })
    await t.client(aiContract).setKey({ provider: 'openai', key: 'test-key-123' })
    return t.host.ctx('test').use('ai')
  }
  const sent = (): string => JSON.stringify(server.seen.map((s) => s.body))

  it('gets no half of a number where what a tool found is cut to fit', async () => {
    const ai = await setup(true, [{ calls: [{ name: 'lookup', input: {} }] }, { text: 'ok' }])
    await ai.complete({ messages: [{ role: 'user', content: 'oi' }], tools: [{ name: 'lookup', description: 'x', input: { type: 'object', properties: {} }, run: async () => `valor: ${`${CPF} `.repeat(10_000)}` }] })
    const found = (server.seen[1]!.body.input as { type?: string; output?: string }[]).find((m) => m.type === 'function_call_output')!.output
    expect(found).toContain('(cut: ask for a narrower part)')
    expect(found).not.toMatch(/\d{2}/)
  })
  it('gets markers, and the person gets their values back, tools included', async () => {
    const looked: unknown[] = []
    const lookup: AiTool = { name: 'lookup', description: 'Finds a person', input: { type: 'object', properties: { who: { type: 'string' } } }, run: async (i) => { looked.push(i); return `telefone ${PHONE}` } }
    const ai = await setup(true, [{ calls: [{ name: 'lookup', input: { who: '[EMAIL_1]' } }] }, { text: 'O CPF é [CPF_1] e o telefone é [PHONE_1].' }])
    let streamed = ''
    const reply = await ai.complete({ messages: [{ role: 'system', content: `Cliente ${EMAIL}` }, { role: 'user', content: `meu cpf é ${CPF}` }], tools: [lookup], onText: (d) => { streamed += d } })
    for (const value of [CPF, PHONE, EMAIL]) expect(sent(), value).not.toContain(value)
    expect(sent()).toContain('[CPF_1]')
    expect(sent()).toContain('[PHONE_1]')
    expect(looked).toEqual([{ who: EMAIL }])
    expect(reply.text).toBe(`O CPF é ${CPF} e o telefone é ${PHONE}.`)
    expect(streamed).toBe(reply.text)
  })

  it('gets markers for what a Markdown file of the person says, as the app itself writes one', async () => {
    const file = docToMarkdown({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Fale com _joao_@exemplo.com ou [maria]_lima@exemplo.com' }] }] }, { escape: true })
    expect(file).toContain(String.raw`\_joao\_@`)
    const ai = await setup(true, [{ text: 'Fale com [EMAIL_1].' }])
    const reply = await ai.complete({ messages: [{ role: 'user', content: file }] })
    expect(sent()).not.toMatch(/joao|lima|@exemplo/)
    expect(reply.text).toBe('Fale com _joao_@exemplo.com.')
  })

  it('gets them as written while the person has not asked otherwise', async () => {
    const ai = await setup(false, [{ text: 'ok' }])
    await ai.complete({ messages: [{ role: 'user', content: `meu cpf é ${CPF}` }] })
    expect(sent()).toContain(CPF)
    expect(sent()).not.toContain('markers')
  })

  it('hides what a tool says about itself, and what is written like a marker', async () => {
    const tool: AiTool = { name: 'send', description: `Sends from the account ${EMAIL}`, input: { type: 'object', properties: {} }, run: async () => 'ok' }
    const ai = await setup(true, [{ text: 'CPF: [CPF_1]. Ana: [CPF_2].' }])
    const reply = await ai.complete({ messages: [{ role: 'system', content: 'Modelo: CPF: [CPF_1]' }, { role: 'user', content: CPF }], tools: [tool] })
    expect(sent()).not.toContain(EMAIL)
    expect(reply.text).toBe(`CPF: [CPF_1]. Ana: ${CPF}.`)
  })

  it('puts values back into an answer in JSON', async () => {
    const ai = await setup(true, [{ text: '{"contact":"[EMAIL_1]"}' }])
    const answer = await ai.json({ messages: [{ role: 'user', content: EMAIL }], schema: { parse: (v) => v as { contact: string } }, jsonSchema: { type: 'object' }, name: 'contact' })
    expect(answer).toEqual({ contact: EMAIL })
    expect(sent()).not.toContain(EMAIL)
  })
})
