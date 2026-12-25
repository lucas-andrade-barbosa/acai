import { execFile } from 'node:child_process'
import { AppError } from '@shared/contract'

/** Windows keeps a list of which app used the microphone, for its privacy page. An app that is using it now has no end time. */
const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone'

export interface MicUser { /** program file name or package, in lower case */ app: string; since: number }
/** `whole` is false when Windows could not hand over all of the list: a program missing from it may still be using the microphone */
export interface MicList { users: MicUser[]; whole: boolean }

/** `reg.exe` writes in the code page of the console. On computers in Portuguese and most of western Europe that is 850. */
const UPPER_850 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0'
export function decode(bytes: Uint8Array): string {
  // some computers are set to use UTF-8 everywhere; text in another code page is hardly ever valid UTF-8
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return Buffer.from(bytes).toString('latin1').replace(/[\x80-\xff]/g, (c) => UPPER_850[c.charCodeAt(0) - 128]!) }
}

/** Reads the answer of `reg query`: the apps that use the microphone now. One that makes no sense is left out alone. */
export function parseUse(text: string): MicUser[] {
  const out: MicUser[] = []
  let key = '', start = '', stop = ''
  const close = (): void => {
    if (key && start && /^0x0+$/i.test(stop)) out.push({ app: appOf(key), since: fromFileTime(start) })
    start = stop = ''
  }
  for (const line of text.split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) { close(); key = line.trim(); continue }
    const value = /^\s+LastUsedTime(Start|Stop)\s+REG_QWORD\s+(0x[0-9a-f]{1,16})\s*$/i.exec(line)
    if (!value) continue
    if (value[1]!.toLowerCase() === 'start') start = value[2]!
    else stop = value[2]!
  }
  close()
  return out
}
/** `...\NonPackaged\C:#Program Files#Zoom#bin#Zoom.exe` is `zoom.exe`; an app from the store is its package name */
export function appOf(key: string): string {
  const name = key.slice(key.lastIndexOf('\\') + 1)
  return (/\\NonPackaged\\/i.test(key) ? name.slice(name.lastIndexOf('#') + 1) : name).toLowerCase()
}
/** Windows counts tenths of microseconds from the year 1601 */
export const fromFileTime = (hex: string): number => Number(BigInt(hex) / 10_000n - 11_644_473_600_000n)

/** Runs `reg.exe`. `code` is what went wrong, if anything: its exit code, or why it did not run to the end. */
export type Reg = (args: string[]) => Promise<{ code: number | string | null; out: Uint8Array }>
const reg: Reg = (args) => new Promise((done) => {
  execFile('reg.exe', args, { windowsHide: true, timeout: 20_000, maxBuffer: 4_000_000, encoding: 'buffer' }, (e, out) => done({ code: e ? (e.killed ? 'timeout' : e.code ?? 'failed') : null, out }))
})

/** The keys of the apps that have not let go of the microphone. */
function holding(text: string): string[] {
  const out: string[] = []
  let key = ''
  for (const line of text.split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) key = line.trim()
    else if (key && /^\s+LastUsedTimeStop\s+REG_QWORD\s+0x0+\s*$/i.test(line)) out.push(key)
  }
  return out
}

/**
 * The apps that use the microphone right now. It only reads; no sound device is touched. The list grows with every version of every
 * program, so Windows is first asked only for who has not let go of it, and since when only for those that `matter`: most of the
 * time that is nobody, and a look costs half.
 * What it throws says nothing about the programs: the error of a failed command holds the whole command line.
 */
export async function micUsers(run: Reg = reg, matter: (app: string) => boolean = () => true): Promise<MicList> {
  const { code, out } = await run(['query', KEY, '/s', '/v', 'LastUsedTimeStop'])
  const text = decode(out)
  // `reg.exe` also answers 1, and names no program, when none ever used the microphone: then the list itself can still be read
  if (code === 1 && !/^HKEY_/im.test(text) && (await run(['query', KEY])).code === null) return { users: [], whole: true }
  // it also ends with an error when only one of the programs could not be read; the others still count
  if (code !== null && !/^HKEY_/im.test(text)) throw new AppError(code === 'timeout' ? 'mic_list_timeout' : typeof code === 'number' ? 'mic_list_unreadable' : 'mic_list_failed', 'Windows did not say which programs use the microphone.')
  const keys = holding(text).filter((key) => matter(appOf(key)))
  let whole = code === null
  if (!keys.length) return { users: [], whole }
  // a name in letters the console does not have cannot be asked for by itself: `reg.exe` writes a `?` in their place, which no path holds
  if (keys.length > 4 || !keys.every((key) => /^[\x20-\x3e\x40-\x7e]+$/.test(key))) {
    const all = await run(['query', KEY, '/s'])
    return { users: parseUse(decode(all.out)).filter((u) => matter(u.app)), whole: whole && all.code === null }
  }
  const users: MicUser[] = []
  for (const key of keys) {
    const one = await run(['query', key])
    // `reg.exe` answers 1 when the program has just been taken off the list
    if (one.code !== null && one.code !== 1) whole = false
    const use = parseUse(decode(one.out)).find((u) => u.app === appOf(key))
    if (use) users.push(use)
  }
  return { users, whole }
}
