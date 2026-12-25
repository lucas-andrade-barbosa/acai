import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Heard, Recogniser, Side } from '@main/modules/recording/ports'
import { EchoGuard, isEcho } from '@main/modules/transcribe/echo'

const line = (text: string, startMs = 0, endMs = startMs + 4000) => ({ text, startMs, endMs })

describe('telling an echo from what the person says', () => {
  it('is one when all the words come back at the same moment, whatever the punctuation', () => {
    expect(isEcho(line('então a gente fecha o contrato na sexta-feira', 300), [line('Então, a gente fecha o contrato na sexta feira!')])).toBe(true)
    // the engine cut the other side in two
    expect(isEcho(line('O frete sai na quinta. Quem recebe é a Lúcia.', 200, 4200), [line('Quem recebe é a Lúcia.', 2100, 4000), line('O frete sai na quinta.', 0, 2000)])).toBe(true)
  })
  it.each([
    ['one word more turns it around', 'A gente fecha o contrato na sexta-feira.', 'A gente não fecha o contrato na sexta-feira.'],
    ['one word less', 'O fornecedor não aceitou o prazo de março.', 'O fornecedor aceitou o prazo de março.'],
    ['the same words with others between them', 'Eu não sei, mas acho que a gente vai conseguir.', 'Eu não acho que vai conseguir.'],
    ['another order', 'O contrato novo vale mais que o antigo.', 'O antigo vale mais que o contrato novo.'],
    ['one word a little different', 'Nós assinamos o contrato com a escola.', 'Nós assinaremos o contrato com a escola.'],
    ['an accent apart', 'O preço da obra esta alto demais.', 'O preço da obra está alto demais.'],
    ['a sign', 'A margem ficou em 10% no ano.', 'A margem ficou em -10% no ano.'],
    ['a sign apart from its number', 'A margem ficou em 10% no ano.', 'A margem ficou em − 10% no ano.'],
    ['a sign before the currency', 'O saldo ficou em R$ 500 no mês.', 'O saldo ficou em -R$ 500 no mês.'],
    ['a sign before a currency of one letter', 'O saldo ficou em € 500 no mês.', 'O saldo ficou em -€ 500 no mês.'],
    ['a sign before the name of the currency', 'O saldo ficou em BRL 500 no mês.', 'O saldo ficou em -BRL 500 no mês.'],
    ['feet or inches', 'A tábua tem 5\' de um lado ao outro.', 'A tábua tem 5" de um lado ao outro.'],
    ['another unit', 'São € 500 por mês no contrato.', 'São £ 500 por mês no contrato.'],
    ['a unit less', 'O reajuste ficou em 10% ao ano.', 'O reajuste ficou em 10 ao ano.'],
    ['a decimal', 'O prazo é de 3, 5 ou 7 dias.', 'O prazo é de 3,5 ou 7 dias.'],
    ['own words after the echo', 'O prazo ficou para o fim de março.', 'O prazo ficou para o fim de março. Mas eu preciso antes.'],
  ])('is not one with %s', (_why, theirs, mine) => {
    expect(isEcho(line(mine, 100), [line(theirs)])).toBe(false)
  })
  it.each(['Sim.', 'Ok, combinado.', 'Bom dia a todos!', 'Nove oito sete seis.'])('never takes a few words for one: %s', (few) => {
    expect(isEcho(line(few, 100, 900), [line(few, 0, 800)])).toBe(false)
  })
  it('is not one when it comes too late, or before the other side spoke', () => {
    const theirs = [line('Vamos fechar o contrato na sexta-feira às dez?', 0, 2700)]
    expect(isEcho(line('Vamos fechar o contrato na sexta-feira às dez.', 200, 2900), theirs)).toBe(true)
    for (const at of [1000, 1500, 2900, 9000]) expect(isEcho(line('Vamos fechar o contrato na sexta-feira às dez.', at, at + 2700), theirs)).toBe(false)
    expect(isEcho(line('Vamos fechar o contrato na sexta-feira às dez.', 3000, 5700), [line('Vamos fechar o contrato na sexta-feira às dez.', 4000, 6700)])).toBe(false)
    // said on purpose right after, and fast
    expect(isEcho(line('na sexta-feira às dez horas', 1300, 2500), [line('na sexta-feira às dez horas', 0, 1200)])).toBe(false)
  })
})

it('is not one when only a part of a line of theirs comes back, because nobody knows when that part was said', () => {
  // heard at 3.0 to 4.8 s, and repeated right after it
  const theirs = line('Bom, pelo que eu vi aqui, o combinado foi que fica na rua das Palmeiras, e o telefone é 48 3222 4510.', 0, 9600)
  expect(isEcho(line('Fica na rua das Palmeiras.', 5000, 7000), [theirs])).toBe(false)
})
it('never hides what somebody repeats after hearing it, while the other side goes on', () => {
  let seed = 7
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647, one = (of: string[]) => of[Math.floor(random() * of.length)]!
  // digits take long to say and few letters to write
  const lasts = (words: string, pace: number) => words.split(' ').filter(Boolean).reduce((ms, w) => ms + (/^\d+$/.test(w) ? w.length * 330 : 70 + w.length * 58) * pace, 0)
  const wrong: unknown[] = []
  for (let i = 0; i < 20_000; i++) {
    const pace = 0.85 + random() * 0.4, off = () => (random() - 0.5) * 300
    const parts = [one(['', 'então', 'olha a gente combinou que', 'bom pelo que eu vi aqui o combinado foi que']), one(['fica na rua das palmeiras', 'o prazo vai até sexta que vem', 'nove oito sete seis cinco', 'quem assina é o diretor da escola']), one(['', 'com o valor de 2450 e depois 1380 por mês', 'e o cep é 88015 200', 'e o telefone é 48 3222 4510'])]
    // the engine may start a new line where the repeated words begin or end
    const theirs: ReturnType<typeof line>[] = []
    let at = 0, saidAt = 0
    parts.forEach((words, n) => {
      const from = at, last = theirs.at(-1)
      at += lasts(words, pace)
      if (n === 1) saidAt = at
      if (!words) return
      if (last && random() < 0.7) { last.text += ` ${words}`; last.endMs = at + off() } else theirs.push(line(words, from + off(), at + off()))
    })
    const from = saidAt + 50 + random() * 500, mine = line(parts[1]!, from + off(), from + lasts(parts[1]!, pace) * (0.8 + random() * 0.6) + off())
    if (isEcho(mine, theirs)) wrong.push({ mine, theirs })
  }
  expect(wrong.slice(0, 3)).toEqual([])
})

describe('the guard during a recording', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const loud = Int16Array.from({ length: 1600 }, (_, i) => (i % 2 ? 6000 : -6000)), quiet = new Int16Array(1600)
  const setup = async (finish: () => Promise<void> = async () => undefined) => {
    let say: (h: Heard) => void = () => undefined, closed = 0
    const inner: Recogniser = { open: async (on) => { say = on.heard; return { push: () => undefined, flush: finish, close: async () => { closed++ } } } }
    const out: Heard[] = [], stream = await new EchoGuard(inner).open({ heard: (h) => out.push(h), problem: () => undefined })
    const sound = (from: number, to: number, pcm = loud) => { for (let t = from; t < to; t += 100) stream.push('system', pcm, t) }
    const heard = (key: string, side: Side, text: string, startMs: number, endMs: number, final = true) => say({ key, side, text, startMs, endMs, final })
    return { out, stream, sound, heard, texts: () => out.map((h) => `${h.side}${h.hidden ? ' hidden' : ''}${h.final ? '' : '?'}:${h.text}`), closed: () => closed }
  }
  const said = 'a reunião de amanhã passou para as três da tarde'

  it('passes own words at once while the other side is silent', async () => {
    const t = await setup()
    t.sound(0, 4000, quiet)
    t.heard('m1', 'mic', said, 0, 4000)
    expect(t.texts()).toEqual([`mic:${said}`])
  })
  it('shows own words while it waits for the other side, then hides the echo without losing it', async () => {
    const t = await setup()
    t.sound(0, 4000)
    t.heard('m1', 'mic', said, 100, 4100)
    // a crash now would keep it
    expect(t.texts()).toEqual([`mic?:${said}`])
    t.heard('s1', 'system', said, 0, 4000)
    expect(t.texts().slice(1)).toEqual([`system:${said}`, `mic hidden:${said}`])
  })
  it('leaves alone what was said while the other side was hardly heard', async () => {
    const t = await setup()
    t.sound(0, 500)
    t.heard('s1', 'system', said, 0, 4000)
    t.heard('m1', 'mic', said, 100, 4100)
    expect(t.texts()[1]).toBe(`mic:${said}`)
  })
  it('does not wait for ever, and loses nothing when it stops', async () => {
    const t = await setup()
    t.sound(0, 9000)
    t.heard('m1', 'mic', said, 0, 4000)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(t.texts()).toEqual([`mic?:${said}`, `mic:${said}`])
    t.heard('m2', 'mic', 'eu mando o resumo ainda hoje', 5000, 8000)
    await t.stream.close()
    expect(t.texts().at(-1)).toBe('mic:eu mando o resumo ainda hoje')
    expect(t.closed()).toBe(1)
  })
  it('settles everything at the end of a recording', async () => {
    const t = await setup(async () => { t.heard('s1', 'system', said, 0, 4000) })
    t.sound(0, 4000)
    t.heard('m1', 'mic', said, 100, 4100)
    t.heard('m2', 'mic', 'eu não posso nesse horário infelizmente', 1000, 3800)
    await t.stream.flush()
    expect(t.texts().slice(2)).toEqual([`system:${said}`, `mic hidden:${said}`, 'mic:eu não posso nesse horário infelizmente'])
  })
  it('settles even when the last words never come', async () => {
    const t = await setup(() => Promise.reject(new Error('gone')))
    t.sound(0, 4000)
    t.heard('m1', 'mic', said, 0, 4000)
    await expect(t.stream.flush()).rejects.toThrow('gone')
    expect(t.texts().at(-1)).toBe(`mic:${said}`)
  })
  it('hides a guess that only repeats the other side, until more words show it is not one', async () => {
    const t = await setup()
    t.sound(0, 2000)
    t.heard('s1', 'system', 'a reunião de amanhã passou', 0, 2000, false)
    t.heard('m1', 'mic', 'a reunião de amanhã passou', 100, 2100, false)
    t.heard('m1', 'mic', 'a reunião de amanhã passou para quando', 100, 3000, false)
    expect(t.texts()).toEqual(['system?:a reunião de amanhã passou', 'mic hidden?:a reunião de amanhã passou', 'mic?:a reunião de amanhã passou para quando'])
  })
})
