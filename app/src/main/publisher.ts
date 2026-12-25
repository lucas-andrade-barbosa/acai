/** What the publisher of this build registered with Google and Microsoft. Filled in while building (`publisher.config.ts`), empty in the repository. */
export interface Publisher {
  /** `verified`: Google has reviewed the app, and no longer shows a warning before its sign-in page */
  google: { clientId: string; clientSecret: string | null; verified: boolean } | null
  microsoft: { clientId: string } | null
}
declare const __ACAI_PUBLISHER__: Publisher | undefined
export const publisher: Publisher = typeof __ACAI_PUBLISHER__ === 'undefined' ? { google: null, microsoft: null } : __ACAI_PUBLISHER__
