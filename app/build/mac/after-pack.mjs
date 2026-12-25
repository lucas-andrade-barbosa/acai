// Signs the Mac app ad hoc, in place of electron-builder: asked for `identity: '-'`, it first takes any certificate of
// the keychain with a hyphen in its name, and the app must not carry anyone's name.
import { execFileSync } from 'node:child_process'
import { closeSync, existsSync, openSync, readdirSync, readSync } from 'node:fs'
import { join } from 'node:path'

/** built on their own (scripts/speech-build-mac.mjs, scripts/mac-helper-build.mjs), and an app without them opens all the same */
const PROGRAMS = ['bin/whisper-server', 'mac/acai-mac']

/** the first four bytes of a program or library of macOS, thin or universal */
const MACH_O = [0xfeedfacf, 0xcffaedfe, 0xcafebabe]

function isMachO(file) {
  const head = Buffer.alloc(4), fd = openSync(file, 'r')
  try { return readSync(fd, head, 0, 4, 0) === 4 && MACH_O.includes(head.readUInt32BE(0)) } finally { closeSync(fd) }
}

const sign = (...args) => execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', ...args], { stdio: 'inherit' })

export default function afterPack({ electronPlatformName, appOutDir, packager }) {
  if (electronPlatformName !== 'darwin') return
  const app = join(appOutDir, `${packager.appInfo.productFilename}.app`)
  const missing = PROGRAMS.filter((file) => !existsSync(join(app, 'Contents', 'Resources', file)))
  if (missing.length) throw new Error(`Build these first, into app/resources: ${missing.join(', ')}`)
  // --deep does not look among the resources, where the transcription program is
  for (const entry of readdirSync(join(app, 'Contents', 'Resources'), { recursive: true, withFileTypes: true })) {
    const file = join(entry.parentPath, entry.name)
    if (entry.isFile() && isMachO(file)) sign(file)
  }
  sign('--deep', app)
}
