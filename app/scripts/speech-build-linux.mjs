#!/usr/bin/env node
// Builds whisper.cpp's server for Linux (x64) into resources/bin, with the small model that tells speech from other sound.
// The same recipe as speech-build.mjs, which is for Windows: the commit, the patches and the model have to stay the same.
// Needs git, cmake, a C++ compiler (GCC 12 or newer) and the Vulkan SDK. What it makes asks for the glibc of the computer it is
// built on, or newer: .github/workflows/installer-linux.yml does it on Ubuntu 22.04.
//
// One program with its processor and graphics parts as separate libraries: when it starts it loads the best ones for the
// computer, and runs on the processor when there is no Vulkan driver. The C++ runtime is inside, so nothing has to be installed.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { join } from 'node:path'

const COMMIT = 'd1be6fde11ac6e0407606b4e42fe72d34add8037' // v1.9.5
const ACTIVITY = {
  url: 'https://huggingface.co/ggml-org/whisper-vad/resolve/9ffd54a1e1ee413ddf265af9913beaf518d1639b/ggml-silero-v6.2.0.bin',
  sha256: '2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987',
}
const { VULKAN_SDK } = process.env
if (process.platform !== 'linux' || process.arch !== 'x64' || !VULKAN_SDK) { console.error('This builds on Linux (x64), with the Vulkan SDK (VULKAN_SDK) installed.'); process.exit(1) }

const app = join(import.meta.dirname, '..'), native = join(app, 'native', 'whisper'), src = join(native, '.build'), build = join(src, 'build-linux'), bin = join(app, 'resources', 'bin')
const run = (cmd, ...args) => { if (spawnSync(cmd, args, { stdio: 'inherit' }).status !== 0) { console.error(`${cmd} ${args[0]} failed`); process.exit(1) } }

if (!existsSync(join(src, '.git'))) run('git', 'clone', '--quiet', '--filter=blob:none', 'https://github.com/ggml-org/whisper.cpp.git', src)
run('git', '-C', src, 'checkout', '--quiet', '--force', COMMIT)
for (const patch of ['server.patch', 'vad-threads.patch']) run('git', '-C', src, 'apply', join(native, patch))

rmSync(build, { recursive: true, force: true })
const flags = `-ffile-prefix-map=${src}=.`, link = '-static-libstdc++ -static-libgcc'
run('cmake', '-S', src, '-B', build, '-DCMAKE_BUILD_TYPE=Release', `-DCMAKE_PREFIX_PATH=${VULKAN_SDK}`,
  '-DBUILD_SHARED_LIBS=ON', '-DGGML_BACKEND_DL=ON', '-DGGML_CPU_ALL_VARIANTS=ON', '-DGGML_NATIVE=OFF', '-DGGML_VULKAN=ON', '-DGGML_OPENMP=OFF',
  '-DWHISPER_BUILD_TESTS=OFF', '-DWHISPER_BUILD_SERVER=ON', '-DWHISPER_SDL2=OFF', '-DWHISPER_CURL=OFF',
  // its libraries are found beside it, wherever that is, and each is one file under one name
  '-DCMAKE_BUILD_WITH_INSTALL_RPATH=ON', '-DCMAKE_INSTALL_RPATH=$ORIGIN', '-DCMAKE_PLATFORM_NO_VERSIONED_SONAME=ON',
  `-DCMAKE_C_FLAGS=${flags}`, `-DCMAKE_CXX_FLAGS=${flags}`, `-DCMAKE_EXE_LINKER_FLAGS=${link}`, `-DCMAKE_SHARED_LINKER_FLAGS=${link}`, `-DCMAKE_MODULE_LINKER_FLAGS=${link}`)
run('cmake', '--build', build, '--target', 'whisper-server', '-j', String(cpus().length))

rmSync(bin, { recursive: true, force: true })
mkdirSync(bin, { recursive: true })
const made = join(build, 'bin')
for (const f of readdirSync(made)) if (f.endsWith('.so') || f === 'whisper-server') {
  copyFileSync(join(made, f), join(bin, f))
  run('strip', '--strip-unneeded', join(bin, f))
  chmodSync(join(bin, f), 0o755)
}
copyFileSync(join(src, 'LICENSE'), join(bin, 'whisper.cpp-LICENSE.txt'))
// eleven seconds of a speech of 1961 in the public domain: the app measures with it whether a model keeps up on the computer
copyFileSync(join(src, 'samples', 'jfk.wav'), join(bin, 'sample.wav'))

const r = await fetch(ACTIVITY.url)
const data = Buffer.from(await r.arrayBuffer())
if (!r.ok || createHash('sha256').update(data).digest('hex') !== ACTIVITY.sha256) { console.error('the speech activity model did not arrive as expected'); process.exit(1) }
writeFileSync(join(bin, 'speech-activity.bin'), data)
console.log(readdirSync(bin).join('\n'))
