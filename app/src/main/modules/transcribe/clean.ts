import type { Piece } from './reader'

const plain = (text: string): string => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** What speech models write when they hear music or nothing: credits and goodbyes learnt from video subtitles. */
const CREDITS = /amara org|^(legendas?|subtitles?|subtitulos?|sous titres?|untertitel) (por|pela|by|par|von|im) |^transcricao e legendas|^(obrigad[oa] por assistir|thanks? (you )?for watching|gracias por ver)( [\p{L} ]{0,20})?$|^(inscreva se no canal|please subscribe)|^(www|https?) /u
const SOUND = /^\s*(?:[[(*♪][^\])*♪]*[\])*♪]\s*)+$|^[\s.…♪-]*$/u

/** Collapses a phrase the model got stuck on. */
function unstuck(text: string): string {
  const words = text.split(/\s+/)
  if (words.length < 8) return text
  for (let n = 1; n <= 12; n++) {
    for (let i = 0; i + n * 4 <= words.length; i++) {
      const phrase = plain(words.slice(i, i + n).join(' '))
      let times = 1
      while (phrase && plain(words.slice(i + times * n, i + (times + 1) * n).join(' ')) === phrase) times++
      if (times >= 4) return unstuck([...words.slice(0, i + n), ...words.slice(i + times * n)].join(' '))
    }
  }
  return text
}

/** Keeps what someone said. `hint` is the word list given to the model, which it sometimes reads back. */
export function clean(pieces: (Piece & { silent?: number; sure?: number })[], hint: string): Piece[] {
  const list = plain(hint), names = hint.split(',').map(plain)
  const out: Piece[] = []
  for (const { silent = 0, sure = 0, ...p } of pieces) {
    const text = unstuck(p.text.replace(/\s+/g, ' ').trim()), bare = plain(text)
    if (!bare || SOUND.test(text) || CREDITS.test(bare)) continue
    if (silent > 0.6 && sure < -1) continue
    // one name said alone is an answer, several in a row are the list
    if (list && bare.split(' ').length > 2 && list.includes(bare) && !names.some((n) => n.includes(bare))) continue
    out.push({ ...p, text })
  }
  return out
}
