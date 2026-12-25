import { execFile } from 'node:child_process'
import { join } from 'node:path'

/** What macOS asks the person about before a program may do it, and where they change their mind. */
export type MacPane = 'microphone' | 'sound' | 'control' | 'automation'

/** The version of macOS as numbers, or null anywhere else. */
export const macVersion = (platform = process.platform, version = process.getSystemVersion?.() ?? ''): [number, number] | null => {
  if (platform !== 'darwin') return null
  const [major = 0, minor = 0] = version.split('.').map((n) => Number.parseInt(n, 10) || 0)
  return [major, minor]
}
export const atLeast = (version: [number, number] | null, major: number, minor = 0): boolean => !!version && (version[0] > major || (version[0] === major && version[1] >= minor))

/** The computer's sound is heard through a CoreAudio tap, which came with macOS 14.2. */
export const hearsComputer = (version: [number, number] | null): boolean => atLeast(version, 14, 2)
/** Since macOS 14.2 it can be asked which programs use a microphone. */
export const knowsMicUsers = hearsComputer
/** Since macOS 27.3 typing into other programs is allowed for all of them or one by one. */
export const allowsOneByOne = (version: [number, number] | null): boolean => atLeast(version, 27, 3)

/** The page of System Settings for a permission. */
export function paneLink(pane: MacPane, version: [number, number] | null): string {
  const anchor = pane === 'microphone' ? 'Privacy_Microphone' : pane === 'automation' ? 'Privacy_Automation' : pane === 'control' ? 'Privacy_Accessibility'
    : atLeast(version, 27) ? 'Privacy_AudioCapture' : 'Privacy_ScreenCapture'
  return `x-apple.systempreferences:com.apple.preference.security?${anchor}`
}

export type HelperRun = (question: 'mic' | 'front', ms: number) => Promise<{ code: number | string | null; out: string }>
/** The app's own small program (native/mac), which comes with it. It answers once and ends. */
export const macHelper = (resources: string): HelperRun => (question, ms) => new Promise((done) => {
  execFile(join(resources, 'mac', 'acai-mac'), [question], { timeout: ms, maxBuffer: 1_000_000 }, (e, out) => done({ code: e ? (e.killed ? 'timeout' : e.code ?? 'failed') : 0, out }))
})
