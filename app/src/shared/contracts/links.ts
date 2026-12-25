import { defineContract, method, noInput } from '../contract'

export const linksContract = defineContract('links', {
  /** the main window can now be told where to go: links that arrived before this are acted on */
  ready: method(noInput).returns<void>(),
}, {} as Record<never, never>)
