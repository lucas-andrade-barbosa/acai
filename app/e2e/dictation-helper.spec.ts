import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { expect, test } from '@playwright/test'

// Windows PowerShell compiles the helper as it starts, so only running it shows that it does. It is asked nothing that
// presses a key or reads the clipboard.
test('the dictation helper compiles and answers', async () => {
  test.skip(process.platform !== 'win32' || !process.env.ACAI_TEST_DEVICES, 'asks the computer which window and field are in front')
  test.setTimeout(120_000)
  const exe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, '..', 'resources', 'dictation', 'keys.ps1')], { stdio: ['pipe', 'pipe', 'pipe'] })
  let errors = ''
  child.stderr.on('data', (data) => { errors += String(data) })
  const answers: string[] = []
  createInterface({ input: child.stdout }).on('line', (line) => answers.push(line))
  child.stdin.end('1 ping\n2 window\n3 mark\n4 check\n')
  await new Promise((resolve) => child.on('exit', resolve))
  expect(errors).toBe('')
  expect(answers).toEqual(['1 ok', expect.stringMatching(/^2 ok (0|\d+:[\d.-]*)$/), expect.stringMatching(/^3 ok \d+$/), '4 ok 40'])
})

// Stand-ins for every call into Windows, so this presses no key and reads nothing: a clock decides when another window
// comes to the front or Alt goes down, while the look at the field takes its time.
const STAND_INS = `
  static int lookTakes, windowAt, altAt; static bool secret; public static int Sent;
  static System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
  public static void Stage(int look, int window, int alt, bool password) { lookTakes = look; windowAt = window; altAt = alt; secret = password; Sent = 0; clock.Restart(); }
  static bool After(int at) { return at >= 0 && clock.ElapsedMilliseconds >= at; }
  static IntPtr GetForegroundWindow() { return new IntPtr(After(windowAt) ? 2 : 1); }
  static short GetAsyncKeyState(int key) { return (short)(key == 0x12 && After(altAt) ? -32768 : 0); }
  static uint SendInput(uint count, Input[] inputs, int size) { Sent++; return count; }
  static uint MapVirtualKey(uint code, uint mapType) { return code; }
  static uint GetClipboardSequenceNumber() { return 7; }
  static uint GetWindowThreadProcessId(IntPtr window, out uint processId) { processId = 1; return 1; }
  static IntPtr OpenProcess(uint access, bool inherit, uint processId) { return new IntPtr(1); }
  static bool CloseHandle(IntPtr handle) { return true; }
  static bool OpenProcessToken(IntPtr process, uint access, out IntPtr token) { token = new IntPtr(1); return true; }
  static string[] Read() { Thread.Sleep(lookTakes); return new string[] { "5.5", secret ? "password" : "" }; }
`

test('nothing is typed when the window or a key changes while the field is being looked at', () => {
  test.skip(process.platform !== 'win32', 'runs Windows PowerShell')
  test.setTimeout(120_000)
  const source = readFileSync(join(import.meta.dirname, '..', 'resources', 'dictation', 'keys.ps1'), 'utf8').replace(/\r\n/g, '\n')
  const script = source.slice(0, source.indexOf('while ($null -ne'))
    .replace(/^.*\[DllImport.*\n/gm, '')
    .replace(/ {2}\/\/ <look>[\s\S]*\/\/ <\/look>\n/, '')
    .replace('public static class AcaiKeys {\n', (head) => head + STAND_INS)
  // had one call been left as it is, running this could press keys on the computer
  expect(script).not.toMatch(/DllImport|extern|FocusedElement/)
  const stages = ['0, -1, -1, $false', '500, 300, -1, $false', '500, -1, 300, $false', '1500, -1, -1, $false', '0, -1, -1, $true']
  const run = stages.map((stage) => `[AcaiKeys]::Stage(${stage}); [Console]::Out.WriteLine([AcaiKeys]::Paste('1:5.5', 7) + ' ' + [AcaiKeys]::Sent)`).join('\n')
  const folder = mkdtempSync(join(tmpdir(), 'acai-helper-'))
  try {
    writeFileSync(join(folder, 'stand-ins.ps1'), `${script}\n${run}\n`)
    const exe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const said = execFileSync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(folder, 'stand-ins.ps1')], { encoding: 'utf8' })
    expect(said.trim().split(/\r?\n/)).toEqual(['ok 1', 'error moved 0', 'error keys_held 0', 'ok unchecked 1', 'error password 0'])
  } finally { rmSync(folder, { recursive: true, force: true, maxRetries: 5 }) }
})
