import { defineContract, method, noInput } from '../contract'

export const notificationsContract = defineContract('notifications', {
  /** shows one now, so the person can see what they look like and whether the system allows them */
  test: method(noInput).returns<{ shown: boolean }>(),
}, {} as Record<never, never>)
