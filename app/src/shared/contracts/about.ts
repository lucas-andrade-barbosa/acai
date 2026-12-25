import { defineContract, method, noInput } from '../contract'

export const aboutContract = defineContract('about', {
  /** asks where to save one text file that helps find a problem; `saved` is false when the person gives up */
  saveDiagnostics: method(noInput).returns<{ saved: boolean }>(),
}, {} as Record<never, never>)
