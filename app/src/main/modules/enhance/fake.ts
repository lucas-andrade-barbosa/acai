import type { Template } from '@shared/types'
import type { Line } from '../../material'

/** Notes the stand-in writes: real sentences from the material under the template's sections, so a demo looks like the real thing. */
export function fakeNotes(template: Template | null, spoken: Line[], own: Line[]): string {
  const titles = template?.sections.map((s) => s.title) ?? ['Resumo', 'Detalhes']
  const every = Math.max(1, Math.floor(spoken.length / 12))
  const points = [...own.map((l) => ({ ...l, text: l.text.replace(/^\s*([-*+]|\d+[.)]|#+)\s*(\[.\]\s*)?/, '') })), ...spoken.filter((_, i) => i % every === 0).slice(0, 12)]
  const size = Math.max(1, Math.ceil(points.length / titles.length))
  return titles.map((title, i) => {
    const mine = points.slice(i * size, (i + 1) * size)
    if (mine.length && template?.style.shape === 'text') return `### ${title}\n${mine.map((l) => `${l.text.replace(/[.!?]?$/, (end) => end || '.')} [[${l.ref}]]`).join(' ')}`
    return mine.length ? `### ${title}\n${mine.map((l) => `- ${l.text} [[${l.ref}]]`).join('\n')}` : ''
  }).filter(Boolean).join('\n\n')
}
