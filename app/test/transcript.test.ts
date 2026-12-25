import { describe, expect, it } from 'vitest'
import { clock, findAll, parseClock, readable, transcriptText, turns, unnamed, whyMissing } from '@shared/transcript'
import type { Segment } from '@shared/types'

const line = (id: string, source: Segment['source'], startMs: number, text: string, speaker: string | null = null): Segment =>
  ({ id, noteId: 'n', source, speakerId: null, speaker, startMs, endMs: startMs + 1000, text, final: true, redacted: false })

describe('transcript text', () => {
  it('writes and reads times', () => {
    expect([clock(0), clock(75_000), clock(3_675_000)]).toEqual(['0:00', '1:15', '1:01:15'])
    expect([parseClock('1:15'), parseClock('1:01:15'), parseClock('2'), parseClock('x'), parseClock('')]).toEqual([75_000, 3_675_000, 120_000, null, null])
  })
  it('joins what one voice says and splits on another voice, a name or a long silence', () => {
    const t = turns([line('b', 'mic', 1500, 'dois'), line('a', 'mic', 0, 'um'), line('c', 'system', 3000, 'três'), line('d', 'system', 4000, 'quatro', 'Rui'), line('e', 'system', 90_000, 'cinco', 'Rui')])
    expect(t.map((x) => [x.side, x.speaker, x.lines.map((l) => l.text).join(' ')])).toEqual([['me', null, 'um dois'], ['them', null, 'três'], ['them', 'Rui', 'quatro'], ['them', 'Rui', 'cinco']])
  })
  it('keeps voices of the same name and hidden lines apart', () => {
    const at = (i: number, more: Partial<Segment>) => ({ ...line(`l${i}`, 'system', i * 1000, `f${i}`, 'Rui'), ...more })
    expect(turns([at(0, { voice: 'n:1:x' }), at(1, { voice: 'n:2:x' }), at(2, { voice: 'n:2:x', hidden: true })])).toHaveLength(3)
  })
  it('knows a number from a name', () => {
    expect([['Pessoa 2', 'n:2:x'], [null, 'r:x'], ['Pessoa 2', 'n:1:x'], ['Rui', 'n:2:x'], ['Pessoa 2', null]].map(([speaker, voice]) => unnamed({ speaker: speaker!, voice: voice! }))).toEqual([true, true, false, false, false])
  })
  it('names the sides when copied', () => {
    expect(transcriptText([line('a', 'mic', 0, 'Oi'), line('b', 'system', 61_000, 'Olá', 'Rui')], { me: 'Eu', them: 'Outros' })).toBe('[0:00] Eu: Oi\n\n[1:01] Rui: Olá')
  })
  describe('a line that a link names', () => {
    const all = [line('dita', 'mic', 0, 'Oi'), { ...line('eco', 'mic', 1000, 'repetida'), hidden: true }, { ...line('tarja', 'mic', 2000, 'tarjada'), redacted: true }, { ...line('ambas', 'mic', 3000, 'as duas'), hidden: true, redacted: true }]
    const why = (id: string, unhide = false) => whyMissing(id, readable(all, unhide), all)
    it('is there when it can be read', () => { expect(why('dita')).toBeNull() })
    it('was hidden, until the person shows the hidden ones', () => { expect([why('eco'), why('eco', true)]).toEqual(['hidden', null]) })
    it('was redacted, whatever is shown', () => { expect([why('tarja'), why('tarja', true), why('ambas', true)]).toEqual(['hidden', 'hidden', 'hidden']) })
    it('is gone when nothing has it, also with no transcript left', () => { expect([why('7'), whyMissing('7', [], [])]).toEqual(['gone', 'gone']) })
    it('is not copied when it is hidden or redacted', () => { expect(transcriptText(all, { me: 'Eu', them: 'Outros' })).toBe('[0:00] Eu: Oi') })
  })
  it('finds words without caring about accents or case, at the right place', () => {
    expect(findAll('Orçamento e orcamento', 'ORÇAMENTO')).toEqual([[0, 9], [12, 21]])
    expect(findAll('café com pão', 'pao')).toEqual([[9, 12]])
    expect(findAll('abc', '  ')).toEqual([])
  })
})
