import { defineContract, method, noInput } from '../contract'
import type { Id } from '../types'

export const onboardingContract = defineContract('onboarding', {
  /** `show` is true on a first run, until the person finishes or skips it */
  state: method(noInput).returns<{ show: boolean }>(),
  finish: method(noInput).returns<void>(),
  restart: method(noInput).returns<void>(),
  /** an invented meeting to look around in; the same one if it is still there */
  sample: method(noInput).returns<{ noteId: Id }>(),
}, {} as { changed: { show: boolean } })
