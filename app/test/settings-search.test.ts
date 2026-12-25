import { describe, expect, it, vi } from 'vitest'
import { searchSettings } from '@app/core/settings-search'

// every feature is loaded for its real words; some look at the window as soon as they are read
vi.hoisted(() => { Object.assign(globalThis, { window: { location: { hash: '' }, matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {}, acai: { invoke: () => new Promise(() => {}), on: () => () => {} } } }) })

const first = (query: string, lang: 'pt-BR' | 'en') => searchSettings(query, lang)[0]?.id

describe('settings search', () => {
  it.each([
    ['tema', 'general'], ['idioma', 'general'], ['atualização', 'about'], ['atualizacao', 'about'], ['atualizações', 'about'],
    ['notificação', 'notifications'], ['notificacoes', 'notifications'], ['atalho', 'shortcuts'], ['atalhos', 'shortcuts'],
    ['microfone', 'audio'], ['microfones', 'audio'], ['senha', 'app-lock'], ['senhas', 'app-lock'], ['backup', 'transfer'], ['bandeja', 'system'],
    ['introdução', 'first-steps'], ['sons', 'audio'],
  ])('finds "%s" in Portuguese', (query, page) => { expect(first(query, 'pt-BR')).toBe(page) })

  it.each([
    ['theme', 'general'], ['themes', 'general'], ['language', 'general'], ['update', 'about'], ['updates', 'about'],
    ['notification', 'notifications'], ['shortcut', 'shortcuts'], ['microphone', 'audio'], ['password', 'app-lock'], ['passwords', 'app-lock'], ['backup', 'transfer'],
  ])('finds "%s" in English', (query, page) => { expect(first(query, 'en')).toBe(page) })

  it('matches the start of words only, every one typed', () => {
    // not inside "sistema"
    expect(searchSettings('tema', 'pt-BR').map((p) => p.id)).not.toContain('system')
    expect(searchSettings('atalhos teclado', 'pt-BR')[0]?.id).toBe('shortcuts')
    expect(searchSettings('atalho zzzz', 'pt-BR')).toEqual([])
    expect(searchSettings('  ', 'pt-BR').length).toBeGreaterThan(10)
  })
})
