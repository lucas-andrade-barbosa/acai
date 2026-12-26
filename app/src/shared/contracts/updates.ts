import { defineContract, method, noInput } from '../contract'

/**
 * `none`: nothing has been released yet. `waiting`: a beta is installed, the beta choice is off and no newer normal version is out.
 * `ready`: the installer is here and was checked; the app restarts only when the person says so.
 */
export type UpdateStatus = 'idle' | 'checking' | 'current' | 'none' | 'waiting' | 'available' | 'downloading' | 'ready' | 'installing' | 'error'
export type UpdateProblem = 'check_failed' | 'recording' | 'no_installer' | 'no_digest' | 'download_failed' | 'verify_failed' | 'run_failed'
export interface UpdateState {
  status: UpdateStatus
  current: string
  /** the newer version, when there is one */
  latest: string | null
  /** false: the person gets it from the release page instead */
  canInstall: boolean
  /** of the download, 0 to 100 */
  progress: number
  checkedAt: number | null
  problem: UpdateProblem | null
}

export const updatesContract = defineContract('updates', {
  state: method(noInput).returns<UpdateState>(),
  check: method(noInput).returns<UpdateState>(),
  /** gets the installer and checks it, while the app goes on being used; where that cannot be, opens the release page. Only ever on the person's request */
  download: method(noInput).returns<UpdateState>(),
  /** runs the installer that is `ready` and quits; only ever on the person's request */
  install: method(noInput).returns<UpdateState>(),
  openRelease: method(noInput).returns<void>(),
}, {} as { changed: UpdateState })
