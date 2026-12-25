import { expect, it } from 'vitest'
import { modelIn, portIn, windowIn, wordsIn } from '@app/core/fits'

it('takes a port only when it is a whole number in range', () => {
  expect(['1024', '47123', '65535'].map(portIn)).toEqual([1024, 47123, 65535])
  expect(['', '471', '1023', '65536', '4712x', '-4712', '4712.5', ' 4712'].map(portIn).filter((v) => v !== undefined)).toEqual([])
})
it('takes a model memory only in range, rounded', () => {
  expect(['2000', '16000.4', '1000000'].map(windowIn)).toEqual([2000, 16000, 1000000])
  expect(['', '160', '1999', '1000001', 'abc'].map(windowIn).filter((v) => v !== undefined)).toEqual([])
})
it('takes a model name that is not blank and not too long, without the spaces around it', () => {
  expect(modelIn('  large-v3 ')).toBe('large-v3')
  expect(['', '   ', 'x'.repeat(201)].map(modelIn).filter((v) => v !== undefined)).toEqual([])
})
it('splits words, without blanks or repeats, within the limits of the setting', () => {
  expect(wordsIn('Marina Prado\nAcme, Acme;\n\n')).toEqual(['Marina Prado', 'Acme'])
  expect(wordsIn('')).toEqual([])
  expect(wordsIn('x'.repeat(100))[0]).toHaveLength(80)
  expect(wordsIn(Array.from({ length: 300 }, (_, i) => `w${i}`).join(','))).toHaveLength(200)
})
