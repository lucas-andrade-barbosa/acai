import { expect, it } from 'vitest'
import { matches } from '@shared/text'
import { byDay, dayLabel } from '@app/modules/library/days'

const at = (s: string) => new Date(s).getTime()
it('names days the way people do, in both languages', () => {
  const now = at('2026-12-23T09:00')
  expect(['2026-12-23T00:01', '2026-12-22T23:59', '2026-12-17T10:00', '2025-03-05T10:00'].map((d) => dayLabel(at(d), 'pt-BR', now))).toEqual(['Hoje', 'Ontem', 'Quinta-feira, 17 de dezembro', 'Quarta-feira, 5 de março de 2025'])
  expect(['2026-12-23T00:01', '2026-12-22T23:59', '2026-12-17T10:00'].map((d) => dayLabel(at(d), 'en', now))).toEqual(['Today', 'Yesterday', 'Thursday, December 17'])
})
it('groups by local day', () => {
  expect(byDay([{ createdAt: at('2026-12-23T00:01') }, { createdAt: at('2026-12-22T23:59') }, { createdAt: at('2026-12-22T01:00') }]).map((g) => g.rows.length)).toEqual([1, 2])
})
it('matches words from their start, ignoring accents', () => {
  expect([matches('Clientes / Ação', 'acao cli'), matches('Vendas', 'das'), matches('Vendas', 'da'), matches('Vendas', 'x')]).toEqual([true, true, false, false])
})
