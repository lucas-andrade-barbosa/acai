/**
 * Where the app starts. What an error nobody caught does is in place before the rest is even loaded, so a feature that
 * fails while it loads is caught too. Waited for: until then Electron does not say that it is ready.
 */
import { failedToStart } from './core/early'

try { await import('./index') } catch (e) { failedToStart(e) }
