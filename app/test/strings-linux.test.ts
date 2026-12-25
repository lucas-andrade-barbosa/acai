import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { linuxStrings } from '../src/renderer/src/core/strings-linux'

/** Read as text, as in i18n.test.ts, so no browser is needed. */
describe('texts on Linux', () => {
  const dir = join(import.meta.dirname, '../src/renderer/src/modules')
  const files = [...readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /(index|strings)\.tsx?$/.test(f)), '../core/strings.ts']
  const common = { 'pt-BR': new Map<string, string>(), en: new Map<string, string>() }
  for (const file of files) {
    const text = readFileSync(join(dir, file), 'utf8')
    const pt = text.indexOf("'pt-BR': {")
    if (pt < 0) continue
    const en = pt + text.slice(pt).search(/\n\s*en: \{/)
    for (const [lang, part] of [['pt-BR', text.slice(pt, en)], ['en', text.slice(en)]] as const) {
      for (const m of part.matchAll(/'([\w.-]+)':\s*('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*")/g)) common[lang].set(m[1]!, m[2]!)
    }
  }
  const names = (text: string): string[] => [...new Set([...text.matchAll(/\{(\w+)/g)].map((m) => m[1]!))].sort()

  it('has the same keys in both languages', () => {
    expect(Object.keys(linuxStrings.en).sort()).toEqual(Object.keys(linuxStrings['pt-BR']).sort())
  })

  it.each(['pt-BR', 'en'] as const)('%s replaces texts that exist, with the same placeholders', (lang) => {
    for (const [key, text] of Object.entries(linuxStrings[lang])) {
      const other = common[lang].get(key)
      expect(other, key).toBeDefined()
      // the old text may name a program only Windows has, never a value the new one lacks or adds
      expect(names(text), key).toEqual(names(other!))
      expect(text, key).not.toContain('\u2014')
      expect(text, key).not.toContain('Windows')
    }
  })
})
