import { execFileSync, spawn } from 'node:child_process'
import { symlinkSync } from 'node:fs'

export type Kind = 'junction' | 'volume' | 'dir' | 'file'
/** The links to folders any account can make here. `volume` is a junction written with the name of the disk instead of its letter, which `lstat` takes for a folder. */
export const FOLDER_LINKS: Kind[] = process.platform === 'win32' ? ['junction', 'volume'] : ['dir']

export function makeLink(kind: Kind, target: string, path: string): void {
  if (kind !== 'volume') return symlinkSync(target, path, kind)
  const disk = execFileSync('mountvol', [target.slice(0, 3), '/L'], { encoding: 'utf8' }).trim()
  execFileSync('cmd', ['/d', '/c', 'mklink', '/J', path, disk + target.slice(3)], { stdio: 'ignore' })
}

/** Has another program hold a file, or a link itself and not what it leads to, so that Windows refuses to remove it. */
export async function hold(path: string): Promise<{ release(): void; stop(): Promise<void> }> {
  // open to read, shared with nobody; 0x02200000 opens a folder, and a link as a link
  const script = `$k=Add-Type -PassThru -Name K -Namespace AcaiTest -MemberDefinition '[DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]public static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(string p,uint a,uint s,IntPtr x,uint c,uint f,IntPtr t);'
$h=$k::CreateFileW('${path}',2147483648,0,[IntPtr]::Zero,3,0x02200000,[IntPtr]::Zero)
if($h.IsInvalid){exit 1}
[Console]::Out.WriteLine('held');[void][Console]::In.ReadLine();$h.Close()`
  const holder = spawn('powershell', ['-NoProfile', '-Command', script])
  const over = new Promise<void>((done) => holder.once('close', () => { done() }))
  const ready = await Promise.race([new Promise<boolean>((yes) => holder.stdout.once('data', () => { yes(true) })), over.then(() => false)])
  if (!ready) throw new Error(`could not hold ${path}`)
  return { release() { holder.stdin.write('\n') }, async stop() { holder.kill(); await over } }
}
