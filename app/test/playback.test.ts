import { describe, expect, it, vi } from 'vitest'
import { Playback, type Shown, type Sound } from '../src/renderer/src/modules/recording/playback'

/** An audio element that makes no sound; `key` is the play key of a keyboard, which reaches it without the app. */
class Silent extends EventTarget {
  src = ''; currentTime = 0; playbackRate = 1; seeking = false; heard = false
  async play() { this.key() }
  key() { this.heard = true; this.dispatchEvent(new Event('play')) }
  pause() { this.heard = false }
  removeAttribute() { this.src = '' }
  at(s: number) { this.currentTime = s; this.dispatchEvent(new Event('timeupdate')) }
}
const parts = [{ id: 'a', startMs: 0, ms: 5000 }, { id: 'b', startMs: 8000, ms: 2000 }]
function player() {
  const audio = new Silent(), failed = vi.fn()
  let now: Shown = { at: 0, on: false, playing: false, speed: 1 }
  const p = new Playback(audio as unknown as Sound, (id) => `file:${id}`, (s) => { now = s }, failed), close = p.open()
  p.use(parts)
  return { audio, failed, p, close, now: () => now }
}

describe('listening to a recording', () => {
  it('goes from one stretch to the next, at the time of the words, and ends', () => {
    const { audio, p, now } = player()
    p.play(4000)
    expect([audio.src, audio.currentTime, now()]).toEqual(['file:a', 4, { at: 4000, on: true, playing: true, speed: 1 }])
    audio.dispatchEvent(new Event('ended'))
    expect([audio.src, audio.currentTime, now().at]).toEqual(['file:b', 0, 8000])
    audio.at(1.5)
    expect(now().at).toBe(9500)
    audio.dispatchEvent(new Event('ended'))
    expect([audio.heard, now().playing]).toEqual([false, false])
  })
  it('stops at once, and nothing but the person brings it back', () => {
    const { audio, p, now } = player()
    p.play(0); audio.at(2)
    p.stop()
    expect([audio.heard, now().playing, now().at]).toEqual([false, false, 2000])
    // the play key, the end of a file and new files are not the person asking the app
    audio.key()
    audio.dispatchEvent(new Event('ended'))
    p.use([...parts])
    expect([audio.heard, now().playing]).toEqual([false, false])
    p.play()
    expect([audio.heard, now().at]).toEqual([true, 2000])
  })
  it('is silent when the file it plays is deleted or the note is left', () => {
    const { audio, p, close, now } = player()
    p.play(0)
    p.use([parts[1]!])
    expect([audio.heard, audio.src, now()]).toMatchObject([false, '', { on: false, playing: false, at: 0 }])
    p.play()
    close()
    expect([audio.heard, audio.src]).toEqual([false, ''])
  })
  it('says that it broke only while somebody listens', () => {
    const { audio, failed, p } = player()
    audio.dispatchEvent(new Event('error'))
    expect(failed).not.toHaveBeenCalled()
    p.play(0)
    audio.dispatchEvent(new Event('error'))
    expect([failed.mock.calls.length, audio.heard]).toEqual([1, false])
  })
})
