#!/usr/bin/env node
// Builds whisper.cpp's server for Windows (x64) into resources/bin, with the small model that tells speech from other sound.
// Runs in GitHub Actions (.github/workflows/speech.yml); needs git, cmake, Visual Studio and the Vulkan SDK.
//
// Adapted from Yogurt (https://github.com/frigadehq/yogurt), Copyright (c) 2026 Frigade, MIT licence: see
// THIRD_PARTY_NOTICES.md. So are the two patches in native/whisper.
//
// One program with its processor and graphics parts as separate libraries: when it starts it loads the best ones for the
// computer, and runs on the processor when there is no Vulkan driver. The C++ runtime is inside, so nothing has to be installed.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { join } from 'node:path'

const COMMIT = 'd1be6fde11ac6e0407606b4e42fe72d34add8037' // v1.9.5
const ACTIVITY = {
  url: 'https://huggingface.co/ggml-org/whisper-vad/resolve/9ffd54a1e1ee413ddf265af9913beaf518d1639b/ggml-silero-v6.2.0.bin',
  sha256: '2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987',
}
if (process.platform !== 'win32' || !process.env.VULKAN_SDK) { console.error('This builds on Windows, with the Vulkan SDK (VULKAN_SDK) installed.'); process.exit(1) }

const app = join(import.meta.dirname, '..'), native = join(app, 'native', 'whisper'), src = join(native, '.build'), build = join(src, 'build'), bin = join(app, 'resources', 'bin')
const run = (cmd, ...args) => { if (spawnSync(cmd, args, { stdio: 'inherit' }).status !== 0) { console.error(`${cmd} ${args[0]} failed`); process.exit(1) } }

if (!existsSync(join(src, '.git'))) run('git', 'clone', '--quiet', '--filter=blob:none', 'https://github.com/ggml-org/whisper.cpp.git', src)
run('git', '-C', src, 'checkout', '--quiet', '--force', COMMIT)
for (const patch of ['server.patch', 'vad-threads.patch']) run('git', '-C', src, 'apply', join(native, patch))

rmSync(build, { recursive: true, force: true })
run('cmake', '-S', src, '-B', build, '-DBUILD_SHARED_LIBS=ON', '-DGGML_BACKEND_DL=ON', '-DGGML_CPU_ALL_VARIANTS=ON', '-DGGML_NATIVE=OFF', '-DGGML_VULKAN=ON', '-DGGML_OPENMP=OFF',
  '-DWHISPER_BUILD_TESTS=OFF', '-DWHISPER_BUILD_SERVER=ON', '-DWHISPER_SDL2=OFF', '-DWHISPER_CURL=OFF', '-DCMAKE_POLICY_DEFAULT_CMP0091=NEW', '-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded')
run('cmake', '--build', build, '--config', 'Release', '--target', 'whisper-server', '-j', String(cpus().length))

rmSync(bin, { recursive: true, force: true })
mkdirSync(bin, { recursive: true })
const made = join(build, 'bin', 'Release')
for (const f of readdirSync(made)) if (f.endsWith('.dll') || f === 'whisper-server.exe') copyFileSync(join(made, f), join(bin, f))
copyFileSync(join(src, 'LICENSE'), join(bin, 'whisper.cpp-LICENSE.txt'))
// eleven seconds of a speech of 1961 in the public domain: the app measures with it whether a model keeps up on the computer
copyFileSync(join(src, 'samples', 'jfk.wav'), join(bin, 'sample.wav'))

// Windows gives a program its arguments in the old code page, so a folder named after José would not be found.
// This makes the program read them as UTF-8.
const kits = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin'
const mt = readdirSync(kits).filter((v) => /^10\./.test(v)).sort().reverse().map((v) => join(kits, v, 'x64', 'mt.exe')).find((p) => existsSync(p))
if (!mt) { console.error('mt.exe (Windows SDK) is needed'); process.exit(1) }
const manifest = join(build, 'utf8.manifest')
writeFileSync(manifest, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3"><security><requestedPrivileges><requestedExecutionLevel level="asInvoker" uiAccess="false"/></requestedPrivileges></security></trustInfo>
  <application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings><activeCodePage xmlns="http://schemas.microsoft.com/SMI/2019/WindowsSettings">UTF-8</activeCodePage></windowsSettings></application>
</assembly>
`)
run(mt, '-nologo', '-manifest', manifest, `-outputresource:${join(bin, 'whisper-server.exe')};#1`)

const r = await fetch(ACTIVITY.url)
const data = Buffer.from(await r.arrayBuffer())
if (!r.ok || createHash('sha256').update(data).digest('hex') !== ACTIVITY.sha256) { console.error('the speech activity model did not arrive as expected'); process.exit(1) }
writeFileSync(join(bin, 'speech-activity.bin'), data)
console.log(readdirSync(bin).join('\n'))
