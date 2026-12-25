import { defineContract, method, noInput } from '../contract'

export const desktopContract = defineContract('desktop', {
  /** leaves for good, even with "keep in the tray" on; asks first while recording */
  quit: method(noInput).returns<void>(),
}, {} as Record<never, never>)
