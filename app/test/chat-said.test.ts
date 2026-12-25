import { expect, it } from 'vitest'
import { said } from '../src/renderer/src/modules/chat/said'

const pt = (key: string): string => ({ 'common.me': 'Eu', 'transcript.them': 'Outros' })[key]!
const line = (quote: string, segmentId: string | null = 's1') => ({ noteId: 'n1', segmentId, startMs: segmentId ? 1000 : null, quote })

it('shows who spoke in the language of the app', () => {
  expect(said(line('Me: a barca sai às oito'), pt)).toBe('Eu: a barca sai às oito')
  expect(said(line('Other: Me: foi o que li'), pt)).toBe('Outros: Me: foi o que li')
})

it('leaves names, the rest of a line and what the person typed as they are', () => {
  for (const c of [line('Inês: combinado'), line('Mercado: Me: não'), line('sem conta na primeira versão'), line('Me: ligar amanhã', null), line('')]) expect(said(c, pt)).toBe(c.quote)
})
