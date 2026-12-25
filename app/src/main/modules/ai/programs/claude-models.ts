/**
 * The models a person can pick in Claude Code. The newest of each family come from the program itself, so they stay right
 * by themselves. It also takes earlier versions by their full name, which it lists nowhere: those are here, and only here.
 */
import { CLAUDE_FAMILIES, knownEfforts, readableModel } from '@shared/ai-models'
import type { AiModel } from '@shared/contracts/ai'
import { claudeEfforts } from '../efforts'
import type { Listed } from '../types'

/** One entry of the list the program gives (`ModelInfo` in Anthropic's Agent SDK reference). */
export interface Offered { value?: string; resolvedModel?: string; supportsEffort?: boolean; supportedEffortLevels?: string[] }

/**
 * Newest first, with the first version of Claude Code that takes each, where its documentation says so. Checked in December
 * 2026 against code.claude.com/docs/en/model-config and the models still served on platform.claude.com.
 */
const VERSIONS: [id: string, since?: string][] = [
  ['claude-opus-5-6', '2.1.354'], ['claude-opus-5-5'], ['claude-opus-5'], ['claude-opus-4-8'], ['claude-opus-4-7'], ['claude-opus-4-6'],
  ['claude-sonnet-5-6', '2.1.354'], ['claude-sonnet-5-5'], ['claude-sonnet-5'], ['claude-sonnet-4-6'],
  ['claude-haiku-5-5'], ['claude-haiku-4-5'],
  ['claude-fable-5-2', '2.1.321'], ['claude-fable-5-1', '2.1.257'], ['claude-fable-5'],
]

const familyOf = (id: string): string | undefined => CLAUDE_FAMILIES.find((f) => id === f || id === `${f}[1m]` || id.startsWith(`claude-${f}-`))
/** What to compare versions by: 5-6 → 506 */
const versionOf = (id: string): number => {
  const [, major = '0', minor = '0'] = /^claude-[a-z]+-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(id) ?? []
  return Number(major) * 100 + Number(minor)
}
/** Whether one version of the program is at least another. */
function reaches(version: string, since: string): boolean {
  const [have, need] = [version, since].map((v) => v.split('.').map(Number))
  for (const [i, n] of need!.entries()) if (n !== have![i]) return (have![i] ?? 0) > n
  return true
}

/**
 * Depending on the plan, Fable is billed to usage credits, and in print mode Claude Code does it without asking:
 * code.claude.com/docs/en/model-config#fable-and-usage-credits
 */
const extra = (id: string): Pick<AiModel, 'extra'> => (familyOf(id) === 'fable' ? { extra: true } : {})

/** The short names alone, for when the program does not tell what they stand for. */
export const FAMILIES: Listed[] = CLAUDE_FAMILIES.map((id) => ({ id, name: readableModel(id), latest: 'unsure', ...extra(id) }))
/** Whether the service itself would not know this name. */
export const onlyHere = (id: string): boolean => !id.startsWith('claude-') || id.endsWith(']')

/** Whether a full name is taken: one of the list, or what a short name of it stands for. False when the program did not tell. */
export function takes(offered: Offered[], version: string, id: string): boolean {
  const undated = (name: string): string => name.replace(/-\d{8}$/, '')
  return choices(offered, version).some((m) => m.id === id && !m.outdated) || offered.some((o) => o.resolvedModel && undated(o.resolvedModel) === undated(id))
}

/** The list to choose from: the newest of each family by its short name, then the earlier ones. `version` is the program's own. */
export function choices(offered: Offered[], version: string): Listed[] {
  const newest: Listed[] = [], others: Listed[] = [], known = new Map<string, number>()
  for (const { value = '', resolvedModel, supportsEffort, supportedEffortLevels } of offered) {
    // "default" is one of the others under another name, and "opusplan" is for writing code
    if (!familyOf(value) || !(onlyHere(value) ? resolvedModel : true)) continue
    const id = resolvedModel ?? value, long = value.endsWith('[1m]')
    const model: Listed = {
      id: value, name: `${readableModel(id.replace(/\[1m\]$/, ''))}${long ? ' (1M)' : ''}`,
      efforts: supportedEffortLevels ? (supportsEffort === false ? [] : knownEfforts(supportedEffortLevels)) : claudeEfforts(id), ...extra(value),
    }
    if (value === familyOf(value)) { newest.push({ ...model, latest: 'always' }); known.set(value, versionOf(id)) } else others.push(model)
  }
  if (!newest.length) return FAMILIES
  for (const [id, since] of VERSIONS) {
    const family = familyOf(id)!, top = known.get(family)
    if (top === undefined || top === versionOf(id)) continue
    // newer than what the short name stands for: this copy of the program is too old for it, or it was kept back
    const newer = versionOf(id) > top, old = newer && !!since && !!version && !reaches(version, since)
    const short = newest.find((m) => m.id === family)!
    if (newer && short.latest !== 'installed') short.latest = old ? 'installed' : 'unsure'
    if (others.some((m) => m.id === id) || newer && !(since && version)) continue
    others.push({ id, name: readableModel(id), efforts: claudeEfforts(id), ...extra(id), ...(old ? { outdated: true } : {}) })
  }
  return [...newest, ...others]
}
