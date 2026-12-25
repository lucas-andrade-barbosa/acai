import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

type Box = Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'> & Partial<Pick<HTMLElement, 'lastElementChild' | 'getBoundingClientRect'>>
/** `top`: where the list was put. `last` was then at its end, and `below` is what was between it and the bottom of the list. */
interface Place { top: number; last: Element | null; below: number }
/** Where each list is known to be while it is followed; past every end once the person has left the end. */
const known = new WeakMap<Box, Place>()
const LEFT: Place = { top: Infinity, last: null, below: 0 }

const below = (el: Box, last: Element): number => (el.getBoundingClientRect?.().bottom ?? 0) - last.getBoundingClientRect().bottom
const here = (el: Box): Place => { const last = el.lastElementChild ?? null; return { top: el.scrollTop, last, below: last ? below(el, last) : 0 } }
/**
 * Whether what was at the end is still where it was in the list. When words further up get shorter, the page moves the list up by itself,
 * and only by its place would that look like the person scrolling.
 */
const inPlace = (el: Box, { last, below: was }: Place): boolean => !!last?.isConnected && below(el, last) >= was - 1

/**
 * For a list's scroll event: whether it is within `near` of its end, and so is followed. The event of being put at the end comes a frame
 * later, when the end may be further on already: a list that has not gone up from where it was put is still followed.
 */
export function isAtEnd(el: Box, near: number): boolean {
  const at = el.scrollHeight - el.scrollTop - el.clientHeight < near || el.scrollTop >= (known.get(el) ?? LEFT).top - 1
  known.set(el, at ? here(el) : LEFT)
  return at
}

/**
 * Puts a followed list at its end, unless the person has just scrolled up. The page hears of a scroll only at the next frame, and what
 * is drawn before that would take the list back to the end, and the scroll would be lost. A list that is higher than where it was put,
 * and not only because it got shorter, was scrolled. `anew` is for a list that begins to be followed, wherever it is.
 */
export function toEnd(el: Box, anew = false): void {
  const was = anew ? undefined : known.get(el)
  if (was !== undefined && el.scrollTop < Math.min(was.top, el.scrollHeight - el.clientHeight) - 1 && !inPlace(el, was)) return
  el.scrollTop = el.scrollHeight
  known.set(el, here(el))
}

/** While `on`, keeps a list at its end as its `content` changes, and when it gets shorter, as it does while a notice shows. */
export function useAtEnd(box: RefObject<HTMLElement | null>, on: boolean, content: unknown): void {
  const was = useRef(false)
  useLayoutEffect(() => {
    if (on && box.current) toEnd(box.current, !was.current)
    was.current = on
  }, [content, on, box])
  useEffect(() => {
    const el = box.current
    if (!on || !el) return
    const sizes = new ResizeObserver(() => toEnd(el))
    sizes.observe(el)
    return () => sizes.disconnect()
  }, [on, box])
}
