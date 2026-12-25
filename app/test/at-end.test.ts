import { expect, it } from 'vitest'
import { isAtEnd, toEnd } from '../src/renderer/src/core/at-end'

/** A list as the browser keeps it: never past its end. */
const list = (scrollHeight: number, clientHeight: number) => {
  let at = 0
  return {
    scrollHeight, clientHeight,
    get scrollTop() { return (at = Math.min(at, Math.max(0, this.scrollHeight - this.clientHeight))) },
    set scrollTop(to: number) { at = Math.max(0, to) },
  }
}

it('follows what is added, and a list that gets shorter or taller', () => {
  const l = list(500, 100)
  toEnd(l)
  expect(l.scrollTop).toBe(400)
  l.scrollHeight = 560; toEnd(l)
  expect(l.scrollTop).toBe(460)
  l.clientHeight = 60; toEnd(l)
  expect(l.scrollTop).toBe(500)
  // taller, or with lines taken away, the browser itself brings it up: nobody scrolled
  l.clientHeight = 200; toEnd(l)
  expect(l.scrollTop).toBe(360)
  l.scrollHeight = 300; toEnd(l)
  l.scrollHeight = 340; toEnd(l)
  expect(l.scrollTop).toBe(140)
})
it('leaves a list that was scrolled up, before and after the page hears of it', () => {
  const l = list(500, 100)
  toEnd(l)
  l.scrollTop = 200
  l.scrollHeight = 560; toEnd(l)
  expect(l.scrollTop).toBe(200)
  expect(isAtEnd(l, 24)).toBe(false)
  toEnd(l)
  expect(l.scrollTop).toBe(200)
})
it('is still followed when the end moved on before the page heard that the list was put there', () => {
  const l = list(500, 100)
  toEnd(l)
  l.clientHeight = 40
  expect(isAtEnd(l, 24)).toBe(true)
  toEnd(l)
  expect(l.scrollTop).toBe(460)
  l.scrollTop = 400
  expect(isAtEnd(l, 24)).toBe(false)
  // on the way down again, and not there yet
  l.scrollTop = 420
  expect(isAtEnd(l, 24)).toBe(false)
})
it('follows again once the person is near the end, or asks to go there', () => {
  const l = list(500, 100)
  toEnd(l)
  l.scrollTop = 385
  expect(isAtEnd(l, 24)).toBe(true)
  l.scrollHeight = 560; toEnd(l)
  expect(l.scrollTop).toBe(460)
  l.scrollTop = 0
  expect(isAtEnd(l, 24)).toBe(false)
  toEnd(l, true)
  expect(l.scrollTop).toBe(460)
})
