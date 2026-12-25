import type { Db } from '../../core/db'
import { redactLog, type Identity } from './redact'

export const LOG_LINES = 500
const RETENTION = ['never', '1d', '1w', '1m', '3m', '6m', '1y']

/**
 * The settings a diagnostics file may show: switches, numbers and fixed choices. Never free text, so a new setting
 * stays out until it is listed here.
 */
export const SHOWN: Record<string, 'boolean' | 'number' | readonly string[]> = {
  'app.theme': ['system', 'light', 'dark'], 'app.language': ['system', 'pt-BR', 'en'], 'app.sidebarOpen': 'boolean', 'app.sidebarWidth': 'number',
  'desktop.closeToTray': 'boolean', 'desktop.openAtLogin': 'boolean', 'desktop.startHidden': 'boolean',
  'notifications.meetingStart': 'boolean', 'notifications.notesReady': 'boolean', 'notifications.recordingStopped': 'boolean', 'notifications.automationFailed': 'boolean', 'notifications.quiet': 'boolean', 'notifications.minutesBefore': 'number',
  'widget.enabled': 'boolean', 'widget.look': ['bar', 'icon'], 'widget.hideFromSharing': 'boolean', 'updates.checkAutomatically': 'boolean', 'updates.beta': 'boolean',
  'privacy.transcriptRetention': RETENTION, 'privacy.audioRetention': RETENTION, 'privacy.lockIdleMinutes': 'number', 'privacy.redactTranscripts': 'boolean',
}

export function shownSettings(all: Record<string, unknown>): [string, unknown][] {
  return Object.entries(SHOWN).filter(([key, kind]) => {
    const value = all[key]
    return typeof kind === 'string' ? typeof value === kind : typeof value === 'string' && kind.includes(value)
  }).map(([key]) => [key, all[key]])
}

/** How many rows each table has: numbers only, never a row. */
export function rowCounts(db: Db): [string, number][] {
  const tables = db.all<{ name: string }>(`SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
  return tables.map(({ name }) => [name, db.get<{ n: number }>(`SELECT count(*) AS n FROM "${name.replaceAll('"', '""')}"`)!.n])
}

export interface Report {
  at: number
  /** name and version of the app, Electron, the system */
  versions: Record<string, string>
  modules: string[]
  tables: [string, number][]
  settings: [string, unknown][]
  log: string[]
  who: Identity
}

export function report(r: Report): string {
  const section = (title: string, lines: string[]) => [``, `[${title}]`, ...lines]
  return [
    'Açaí diagnostics', `generated: ${new Date(r.at).toISOString()}`,
    ...Object.entries(r.versions).map(([k, v]) => `${k}: ${v}`),
    `modules: ${[...r.modules].sort().join(', ')}`,
    ...section('rows per table', r.tables.map(([name, n]) => `${name}: ${n}`)),
    ...section('settings', r.settings.map(([key, value]) => `${key}: ${String(value)}`)),
    ...section(`log, last ${LOG_LINES} lines`, redactLog(r.log.slice(-LOG_LINES), r.who)),
    '',
  ].join('\n')
}
