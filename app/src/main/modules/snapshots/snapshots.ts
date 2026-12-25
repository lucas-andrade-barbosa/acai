import { AppError } from '@shared/contract'
import { MAX_ATTACHMENT_BYTES } from '@shared/contracts/attachments'
import { snapshotsContract, type SnapshotSource } from '@shared/contracts/snapshots'
import { defineModule, type Ctx, type MainModule, type Services } from '../../core/module'

export interface Picture { isEmpty(): boolean; toPNG(): Uint8Array; toJPEG(quality: number): Uint8Array; toDataURL(): string }
export interface Shot { id: string; name: string; picture: Picture }
export interface ScreenPort {
  /** pictures of everything of these kinds, at most this big: the system cannot be asked for a single one */
  shots(kinds: SnapshotSource['kind'][], size: { width: number; height: number }): Promise<Shot[]>
  /** the size of the largest screen, in real pixels */
  largest(): { width: number; height: number }
  /** takes the app's own windows off the screen; the answer puts them back */
  away(): Promise<() => void>
}
const PREVIEW = { width: 320, height: 200 }
const kindOf = (id: string): SnapshotSource['kind'] => id.startsWith('screen:') ? 'screen' : 'window'

export const snapshotsModule = (createPort: (ctx: Ctx) => ScreenPort): MainModule => defineModule({
  id: 'snapshots',
  setup(ctx) {
    const port = createPort(ctx)
    const unlocked = (): void => {
      let locked = false
      try { locked = (ctx.use('privacy' as keyof Services) as unknown as { locked(): boolean }).locked() } catch { /* without that feature nothing is ever locked */ }
      if (locked) throw new AppError('locked', 'Unlock the app first.')
    }
    /** Looks at the screen, and lets nothing of it out of here when the app was locked meanwhile. */
    const look: ScreenPort['shots'] = async (kinds, size) => {
      unlocked()
      const shots = await port.shots(kinds, size)
      unlocked()
      return shots
    }
    // one at a time, or the second would remember the windows as they are while the first has them away
    let line: Promise<unknown> = Promise.resolve()
    const inLine = <T>(run: () => Promise<T>): Promise<T> => { const next = line.then(run); line = next.catch(() => undefined); return next }
    ctx.handle(snapshotsContract, {
      sources: async () => (await look(['screen', 'window'], PREVIEW))
        // a minimised window has no picture
        .filter((s) => !s.picture.isEmpty())
        .map((s) => ({ id: s.id, kind: kindOf(s.id), name: s.name, preview: s.picture.toDataURL() })),
      take: ({ id }) => inLine(async () => {
        unlocked()
        // the app would be in a picture of the screen, with the small pictures of every other window; and it may lie over a window
        const back = await port.away()
        let shots: Shot[]
        try { shots = await look([kindOf(id)], port.largest()) } finally { back() }
        const shot = shots.find((s) => s.id === id)
        // closed or minimised since it was offered
        if (!shot || shot.picture.isEmpty()) throw new AppError('snapshot_gone', 'This window can no longer be seen.')
        const png = shot.picture.toPNG()
        return png.byteLength <= MAX_ATTACHMENT_BYTES ? { mime: 'image/png', data: png } : { mime: 'image/jpeg', data: shot.picture.toJPEG(85) }
      }),
    })
  },
})
