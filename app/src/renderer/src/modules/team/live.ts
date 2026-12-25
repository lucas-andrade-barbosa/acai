import { useEffect } from 'react'
import { create } from 'zustand'
import { enhanceContract } from '@shared/contracts/enhance'
import { recipesContract } from '@shared/contracts/recipes'
import { teamContract, type TeamOffer, type TeamState } from '@shared/contracts/team'
import { client, subscribe } from '../../core/api'
import { t } from '../../core/i18n'
import { confirm, toast, toastError } from '../../ui'

export const team = client(teamContract)

const useStore = create<{ team: TeamState | null }>(() => ({ team: null }))
let latest = 0
export function reload(): void {
  const run = ++latest
  team.list().then((next) => { if (run === latest) useStore.setState({ team: next }) }, toastError)
}

/** While someone looks at a list, what is offered: asked for once, however many rows show it, and again when anything changed. */
let looking = 0
let stop: (() => void)[] = []
export function useTeam(): TeamState | null {
  useEffect(() => {
    if (looking++ === 0) {
      // a text of one's own that changed may now differ from what colleagues see
      stop = [subscribe(teamContract, 'changed', reload), subscribe(enhanceContract, 'templatesChanged', reload), subscribe(recipesContract, 'changed', reload)]
      reload()
    }
    return () => { if (--looking === 0) { stop.forEach((off) => off()); stop = [] } }
  }, [])
  return useStore((s) => s.team)
}

export async function removeOffer(o: TeamOffer): Promise<boolean> {
  if (!await confirm({ title: t('team.remove.ask', { name: o.name }), body: t('team.remove.body'), confirm: t('team.remove'), danger: true })) return false
  try { await team.remove({ id: o.id }); toast(t('team.removed')); return true } catch (e) { toastError(e); return false }
}
