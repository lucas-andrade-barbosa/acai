/** One sign-in at a time, kept apart from the screens: it goes on while the person walks through the app. */
import { create } from 'zustand'
import { calendarContract, type CalendarAccount } from '@shared/contracts/calendar'
import { client } from '../../core/api'
import { t } from '../../core/i18n'
import { toast } from '../../ui'

const calendar = client(calendarContract)

export type Service = 'google' | 'microsoft'
export const SERVICES: Service[] = ['google', 'microsoft']
/** the names are the same in every language */
export const NAME: Record<Service, string> = { google: 'Google', microsoft: 'Microsoft' }
export const isService = (kind: CalendarAccount['kind']): kind is Service => kind === 'google' || kind === 'microsoft'

export interface Attempt { service: Service; /** the account being connected again or given a permission */ account: { id: string; name: string } | null; write: boolean }
interface State {
  waiting: Attempt | null
  /** the last one that did not end well, until the next */
  failed: (Attempt & { code: string }) | null
}
export const useSignIn = create<State>(() => ({ waiting: null, failed: null }))

/** Answers with the connected account, or null; what went wrong is kept in the state, for the screen to tell. */
export async function signIn(service: Service, { account = null, write = false }: Partial<Pick<Attempt, 'account' | 'write'>> = {}): Promise<CalendarAccount | null> {
  const attempt: Attempt = { service, account, write }
  useSignIn.setState({ waiting: attempt, failed: null })
  // another one began meanwhile: what happens to this one is no longer on the screen
  const mine = (): boolean => useSignIn.getState().waiting === attempt
  try {
    const connected = await calendar.connect({ kind: service, write, ...(account ? { accountId: account.id } : {}) })
    if (mine()) useSignIn.setState({ waiting: null })
    if (account && connected.id !== account.id) toast(t('calendar.signedIn.other', { name: connected.name, wanted: account.name }), { ms: 12_000 })
    else toast(t('calendar.signedIn', { name: connected.name }))
    return connected
  } catch (e) {
    const code = (e as { code?: string }).code ?? 'internal'
    if (mine()) useSignIn.setState({ waiting: null, failed: code === 'oauth_cancelled' ? null : { ...attempt, code } })
    return null
  }
}
/** Shows the service's page again, for whoever closed or lost it. */
export const openAgain = (): Promise<void> => calendar.reopenSignIn()
export function cancelSignIn(): void { void calendar.cancelConnect() }
