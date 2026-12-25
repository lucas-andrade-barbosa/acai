#!/usr/bin/env node
// Builds the small program that answers what Electron cannot ask of macOS (native/mac/acai-mac.m) into resources/mac.
// Usage: node scripts/mac-helper-build.mjs [arm64|x64]. Needs Apple's command line tools and nothing else.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

if (process.platform !== 'darwin') { console.error('This program is only for macOS.'); process.exit(1) }
const arch = { arm64: 'arm64', x64: 'x86_64' }[process.argv[2] ?? 'arm64']
if (!arch) { console.error('Say arm64 or x64.'); process.exit(1) }

const app = join(import.meta.dirname, '..'), out = join(app, 'resources', 'mac'), program = join(out, 'acai-mac')
const run = (file, args) => execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
run('/usr/bin/clang', ['-arch', arch, '-mmacosx-version-min=13.0', '-O2', '-fobjc-arc', '-Wall', '-Wextra', '-Werror', '-framework', 'AppKit', '-framework', 'CoreAudio', '-framework', 'ApplicationServices', '-o', program, join(app, 'native', 'mac', 'acai-mac.m')])
run('/usr/bin/strip', ['-x', program])
// stripping undoes the signature that Apple silicon asks for; the package signs it again
run('/usr/bin/codesign', ['--force', '--sign', '-', program])

// it must run on a computer that has none of the tools it was built with
const outside = run('/usr/bin/otool', ['-L', program]).split('\n').slice(1).map((l) => l.trim().split(' ')[0]).filter((l) => l && !/^\/(System\/Library|usr\/lib)\//.test(l))
if (outside.length) { console.error(`It needs what a Mac does not have: ${outside.join(', ')}`); process.exit(1) }
console.log(`Built ${program} (${arch})`)
