import { afterEach, describe, expect, it } from 'vitest'
import { setup } from './connectors/harness'
import { appLanguage, setSystemLocale } from '@main/language'

afterEach(() => setSystemLocale(Intl.DateTimeFormat().resolvedOptions().locale))
const settings = (value: string) => ({ all: () => ({ 'app.language': value }) }) as unknown as Parameters<typeof appLanguage>[0]

describe('the language of what the app writes by itself', () => {
  it('follows the computer until the person chooses one', () => {
    setSystemLocale('en-US')
    expect(appLanguage(settings('system'))).toBe('en')
    expect(appLanguage(settings('pt-BR'))).toBe('pt-BR')
    setSystemLocale('pt-BR')
    expect(appLanguage(settings('system'))).toBe('pt-BR')
  })
})

it('sends a note to a connection in English on a computer in English', async () => {
  const w = await setup()
  try {
    setSystemLocale('en-US')
    const { connectionId } = await w.api.connect({ provider: 'google-docs', fields: {} })
    const include = { summary: true, notes: true, transcript: true, people: true }
    const { text } = await w.api.preview({ noteId: w.noteId, connectionId, action: 'document', options: {}, include })
    expect(text).toContain('Transcript')
    expect(text).not.toMatch(/Transcrição|Participantes|Minhas notas/)
  } finally { await w.dispose() }
})
