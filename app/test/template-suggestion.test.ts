import { describe, expect, it } from 'vitest'
import type { Signals } from '@main/modules/enhance/rules'
import { suggest } from '@main/modules/enhance/suggest'

const about = (patch: Partial<Signals>): Signals => ({ titles: ['', ''], who: 'unknown', others: 0, repeats: false, met: false, ...patch })
const all = () => true
const of = (patch: Partial<Signals>) => suggest(about(patch), all)

describe('the suggested template', () => {
  it('goes by words of the title, in both languages, whoever is there', () => {
    const titled: [string, string][] = [
      ['Entrevista - vaga de analista', 'acai-job-interview'], ['Interview: backend candidate', 'acai-job-interview'],
      ['Entrevista com usuários do app', 'acai-user-research'], ['1:1 Marina', 'acai-one-on-one'], ['One on one', 'acai-one-on-one'],
      ['Daily', 'acai-team'], ['Reunião de equipe', 'acai-team'], ['Treinamento da equipe', 'acai-class'],
      ['Primeira conversa com a escola', 'acai-client-discovery'], ['Acompanhamento do cliente', 'acai-client-follow-up'],
      ['Brainstorm de campanha', 'acai-ideas'], ['Reunião de diretoria', 'acai-board'], ['Project kickoff', 'acai-project'],
    ]
    for (const [title, templateId] of titled) expect(of({ titles: [title], who: 'outside', others: 3 }), title).toEqual({ templateId, why: 'title' })
    expect(of({ titles: ['', 'Sprint planning'] })).toEqual({ templateId: 'acai-project', why: 'title' })
  })
  it('does not take a word inside another one for it', () => {
    for (const title of ['Onboarding', 'Dashboard de vendas', 'Classificação de leads', 'Cadastro de usuário', 'Almoço', 'Reunião do Microsoft Teams', 'Microsoft Teams Meeting', 'Meeting in Microsoft Teams', 'Relatório 1-1-2026', 'Boarding GRU', 'Teamviewer suporte']) expect(of({ titles: [title] }), title).toBeNull()
  })
  it('still reads what the title says besides the program of the call', () => {
    for (const [title, templateId] of [['Team sync (Zoom)', 'acai-team'], ['Daily no Microsoft Teams', 'acai-team'], ['1-1 Marina', 'acai-one-on-one'], ['Board meeting', 'acai-board']]) expect(of({ titles: [title!] }), title).toEqual({ templateId, why: 'title' })
  })
  it('goes by who is there when the title says nothing', () => {
    expect(of({ who: 'company', others: 1 })).toEqual({ templateId: 'acai-one-on-one', why: 'oneToOne' })
    expect(of({ who: 'unknown', others: 1, repeats: true })).toEqual({ templateId: 'acai-one-on-one', why: 'oneToOne' })
    expect(of({ who: 'company', others: 4, repeats: true })).toEqual({ templateId: 'acai-team', why: 'team' })
    expect(of({ who: 'outside', others: 1 })).toEqual({ templateId: 'acai-client-discovery', why: 'outsideNew' })
    expect(of({ who: 'outside', others: 2, repeats: true })).toEqual({ templateId: 'acai-client-follow-up', why: 'outsideKnown' })
    expect(of({ who: 'outside', others: 2, met: true })).toEqual({ templateId: 'acai-client-follow-up', why: 'outsideKnown' })
  })
  it('says nothing without a signal, and never a template the person hid', () => {
    for (const signals of [{}, { who: 'company' as const, others: 4 }, { who: 'unknown' as const, others: 4, repeats: true }, { who: 'alone' as const, repeats: true }]) expect(of(signals)).toBeNull()
    expect(suggest(about({ titles: ['Daily'] }), (id) => id !== 'acai-team')).toBeNull()
  })
})
