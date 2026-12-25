import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** Every feature must speak both languages. Read as text, so no browser is needed. */
describe('translations', () => {
  const dir = join(import.meta.dirname, '../src/renderer/src/modules')
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /(index|strings)\.tsx?$/.test(f))
  it.each(files)('%s has the same keys in both languages', (file) => {
    const text = readFileSync(join(dir, file), 'utf8')
    const at = { pt: text.indexOf("'pt-BR': {"), en: text.search(/\n\s*en: \{/) }
    if (at.pt < 0) return
    const keys = (s: string) => new Set([...s.matchAll(/(?:^|[{,]\s*|\n\s*)'([\w.-]+)':\s/g)].map((m) => m[1]).filter((k) => k !== 'pt-BR'))
    expect([...keys(text.slice(at.en))].sort()).toEqual([...keys(text.slice(at.pt, at.en))].sort())
  })
  // every feature's texts go into one list, where a second text under the same key silently replaces the first
  it('no two features use the same key', () => {
    const owners = new Map<string, string[]>()
    for (const file of [...files, '../core/strings.ts']) {
      const text = readFileSync(join(dir, file), 'utf8')
      const from = text.indexOf("'pt-BR': {")
      if (from < 0) continue
      for (const [, key] of text.slice(from, from + text.slice(from).search(/\n\s*en: \{/)).matchAll(/(?:^|[{,]\s*|\n\s*)'([\w.-]+)':\s/g)) if (key !== 'pt-BR') owners.set(key!, [...(owners.get(key!) ?? []), file])
    }
    expect(owners.size).toBeGreaterThan(300)
    expect([...owners].filter(([, where]) => where.length > 1)).toEqual([])
  })
})
