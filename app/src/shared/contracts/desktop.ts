import { defineContract, method, noInput } from '../contract'

export const desktopContract = defineContract('desktop', {
  /** leaves for good, even with "keep in the tray" on; asks first while recording */
  quit: method(noInput).returns<void>(),
  /** whether this desktop shows tray icons; on Linux not every one does, and it can change */
  tray: method(noInput).returns<{ shown: boolean }>(),
}, {} as { trayChanged: { shown: boolean } })
