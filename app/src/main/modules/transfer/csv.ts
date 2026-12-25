/** A CSV reader and the guess of which column is what. */
import { CSV_FIELDS, type CsvField, type CsvMapping } from '@shared/contracts/transfer'
import { fold } from './text'

export interface Table { headers: string[]; rows: string[][] }

/** The separator that appears most in the header line, outside quotes. */
export function separatorOf(text: string): ',' | ';' | '\t' {
  const count = { ',': 0, ';': 0, '\t': 0 }
  let quoted = false
  for (const c of text) {
    if (c === '"') quoted = !quoted
    else if (!quoted && c === '\n') break
    else if (!quoted && (c === ',' || c === ';' || c === '\t')) count[c]++
  }
  return count[';'] > count[','] && count[';'] >= count['\t'] ? ';' : count['\t'] > count[','] ? '\t' : ','
}

/** RFC 4180 and what spreadsheets really write: quotes doubled, line breaks inside quotes, a stray BOM. */
export function parseCsv(input: string, maxRows = 20_000): Table {
  let text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  // Excel's own hint line
  const hint = /^sep=(.)\n/i.exec(text)
  if (hint) text = text.slice(hint[0].length)
  const sep = hint?.[1] ?? separatorOf(text)
  const records: string[][] = []
  let record: string[] = [], field = '', quoted = false, i = 0
  const endField = (): void => { record.push(field); field = '' }
  const endRecord = (): void => {
    endField()
    if (record.some((f) => f.trim())) records.push(record)
    record = []
    if (records.length > maxRows + 1) throw new Error('too many rows')
  }
  while (i < text.length) {
    const c = text[i]!
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i += 2; continue }
      if (c === '"') quoted = false
      else field += c
    } else if (c === '"' && field === '') quoted = true
    else if (c === sep) endField()
    else if (c === '\n') endRecord()
    else field += c
    i++
  }
  if (quoted) throw new Error('a quoted field was never closed')
  if (field || record.length) endRecord()
  const [headers = [], ...rows] = records
  return { headers: headers.map((h) => h.trim()), rows }
}

/** What each column is usually called, in English and Portuguese, best match first. */
const SYNONYMS: Record<CsvField, string[]> = {
  title: ['title', 'titulo', 'meeting title', 'titulo da reuniao', 'meeting name', 'nome da reuniao', 'meeting', 'reuniao', 'name', 'nome', 'subject', 'assunto', 'topic', 'topico'],
  date: ['date', 'data', 'meeting date', 'data da reuniao', 'start time', 'start date', 'started at', 'inicio', 'data de inicio', 'date time', 'data e hora', 'data/hora', 'created at', 'created', 'created time', 'criado em', 'data de criacao', 'start', 'when', 'quando'],
  attendees: ['attendees', 'participants', 'participantes', 'attendee emails', 'participant emails', 'presentes', 'invitees', 'convidados', 'people', 'pessoas'],
  notes: ['notes', 'notas', 'my notes', 'minhas notas', 'private notes', 'notas pessoais', 'anotacoes', 'minhas anotacoes', 'content', 'conteudo', 'description', 'descricao', 'body', 'texto'],
  summary: ['summary', 'resumo', 'ai summary', 'resumo da ia', 'ai notes', 'notas da ia', 'enhanced notes', 'meeting summary', 'resumo da reuniao', 'overview', 'minutes', 'ata'],
  transcript: ['transcript', 'transcricao', 'full transcript', 'transcricao completa', 'meeting transcript', 'transcript text', 'transcription'],
  folder: ['folder', 'pasta', 'folders', 'pastas', 'folder name', 'nome da pasta', 'category', 'categoria', 'list', 'lista'],
  tags: ['tags', 'etiquetas', 'labels', 'marcadores', 'rotulos'],
}

export function guessMapping(headers: string[]): CsvMapping {
  const names = headers.map(fold)
  const taken = new Set<number>()
  const mapping = Object.fromEntries(CSV_FIELDS.map((f) => [f, null])) as CsvMapping
  // exact names first, for every field, so that "meeting" does not take what "meeting date" names
  for (const match of [(h: string, s: string) => h === s, (h: string, s: string) => h.startsWith(`${s} `) || h.endsWith(` ${s}`) || h.startsWith(`${s} (`)]) {
    for (const field of CSV_FIELDS) {
      if (mapping[field] !== null) continue
      for (const synonym of SYNONYMS[field]) {
        const s = fold(synonym)
        const at = names.findIndex((h, i) => !taken.has(i) && match(h, s))
        if (at >= 0) { mapping[field] = at; taken.add(at); break }
      }
    }
  }
  return mapping
}

export const hasContentColumns = (m: CsvMapping): boolean => m.notes !== null || m.summary !== null || m.transcript !== null
