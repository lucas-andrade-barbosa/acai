#!/usr/bin/env node
// Builds whisper.cpp's server for macOS into resources/bin, with the small model that tells speech from other sound.
// Needs git, cmake and Xcode's command line tools. `node scripts/speech-build-mac.mjs [arm64|x64]`, arm64 when not said.
//
// The source commit, the patches and the model are the ones of speech-build.mjs, and are read from it, so they cannot differ.
// Unlike there it is one program with everything inside: it needs only what macOS has. Metal compiles the graphics
// programs when it starts, from sources inside it, so the build does not need the Metal Toolchain.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { join } from 'node:path'

const fail = (why) => { console.error(why); process.exit(1) }
const windows = readFileSync(join(import.meta.dirname, 'speech-build.mjs'), 'utf8')
const from = (what) => what.exec(windows)?.[1] ?? fail(`speech-build.mjs changed: ${what} is not in it any more`)
const COMMIT = from(/const COMMIT = '([0-9a-f]{40})'/)
const ACTIVITY = { url: from(/\burl: '(https:[^']+)'/), sha256: from(/\bsha256: '([0-9a-f]{64})'/) }
const PATCHES = [...from(/for \(const patch of \[([^\]]+)\]\)/).matchAll(/'([^']+)'/g)].map((m) => m[1])
/** the oldest macOS that the app's Electron runs on */
const MACOS = '13.0'

const arch = process.argv[2] ?? 'arm64'
const osxArch = { arm64: 'arm64', x64: 'x86_64' }[arch] ?? fail('The architecture is arm64 or x64.')
if (process.platform !== 'darwin') fail('This builds on macOS.')

const app = join(import.meta.dirname, '..'), native = join(app, 'native', 'whisper'), src = join(native, '.build'), build = join(src, `build-mac-${arch}`), bin = join(app, 'resources', 'bin')
const run = (cmd, ...args) => { if (spawnSync(cmd, args, { stdio: 'inherit' }).status !== 0) fail(`${cmd} ${args[0]} failed`) }
const output = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8' })

if (!existsSync(join(src, '.git'))) run('git', 'clone', '--quiet', '--filter=blob:none', 'https://github.com/ggml-org/whisper.cpp.git', src)
run('git', '-C', src, 'checkout', '--quiet', '--force', COMMIT)
for (const patch of PATCHES) run('git', '-C', src, 'apply', join(native, patch))

rmSync(build, { recursive: true, force: true })
// the processor of any Mac that can run the app: every Apple Silicon one, and Intel ones of 2017 or later
const processor = arch === 'x64' ? ['SSE42', 'AVX', 'AVX2', 'BMI2', 'FMA', 'F16C'].map((f) => `-DGGML_${f}=ON`) : []
// otherwise the program would hold the folder it was built in
const unnamed = `-ffile-prefix-map=${src}=whisper.cpp`
run('cmake', '-S', src, '-B', build, '-DCMAKE_BUILD_TYPE=Release', `-DCMAKE_OSX_ARCHITECTURES=${osxArch}`, `-DCMAKE_OSX_DEPLOYMENT_TARGET=${MACOS}`,
  '-DBUILD_SHARED_LIBS=OFF', '-DCMAKE_SKIP_RPATH=ON', `-DCMAKE_C_FLAGS=${unnamed}`, `-DCMAKE_CXX_FLAGS=${unnamed}`,
  '-DGGML_METAL=ON', '-DGGML_METAL_EMBED_LIBRARY=ON', '-DGGML_NATIVE=OFF', ...processor, '-DGGML_OPENMP=OFF', '-DGGML_CCACHE=OFF',
  '-DWHISPER_BUILD_TESTS=OFF', '-DWHISPER_BUILD_SERVER=ON', '-DWHISPER_SDL2=OFF', '-DWHISPER_CURL=OFF')
run('cmake', '--build', build, '--target', 'whisper-server', '-j', String(cpus().length))

rmSync(bin, { recursive: true, force: true })
mkdirSync(bin, { recursive: true })
const program = join(bin, 'whisper-server')
copyFileSync(join(build, 'bin', 'whisper-server'), program)
copyFileSync(join(src, 'LICENSE'), join(bin, 'whisper.cpp-LICENSE.txt'))
// eleven seconds of a speech of 1961 in the public domain: the app measures with it whether a model keeps up on the computer
copyFileSync(join(src, 'samples', 'jfk.wav'), join(bin, 'sample.wav'))
// and test/speech-real.test.ts reads it from here
copyFileSync(join(src, 'samples', 'jfk.wav'), join(native, 'sample.wav'))

run('strip', '-x', program)
// Apple Silicon starts no program without a signature
run('codesign', '--force', '--sign', '-', program)

// nothing that a fresh Mac lacks
const needs = output('otool', '-L', program).split('\n').slice(1).map((l) => l.trim().split(' (')[0]).filter(Boolean)
const foreign = needs.filter((l) => !l.startsWith('/usr/lib/') && !l.startsWith('/System/'))
if (foreign.length) fail(`whisper-server needs what is not part of macOS:\n${foreign.join('\n')}`)
const loads = output('otool', '-l', program)
if (loads.includes('LC_RPATH')) fail('whisper-server looks for libraries in other folders (LC_RPATH)')
if (/\bminos (\S+)/.exec(loads)?.[1] !== MACOS) fail(`whisper-server is not made for macOS ${MACOS}`)
if (output('lipo', '-archs', program).trim() !== osxArch) fail(`whisper-server is not made for ${osxArch}`)
if (readFileSync(program).includes(app)) fail('whisper-server holds the folder it was built in')
run('codesign', '--verify', '--strict', program)
console.log(needs.join('\n'))

const r = await fetch(ACTIVITY.url)
const data = Buffer.from(await r.arrayBuffer())
if (!r.ok || createHash('sha256').update(data).digest('hex') !== ACTIVITY.sha256) fail('the speech activity model did not arrive as expected')
writeFileSync(join(bin, 'speech-activity.bin'), data)
console.log(readdirSync(bin).join('\n'))
