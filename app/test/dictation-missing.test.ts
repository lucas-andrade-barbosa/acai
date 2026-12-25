import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { SpeechStatus } from '@shared/contracts/transcribe'
import { missing } from '../src/renderer/src/modules/dictation/missing'

const status = (over: Partial<SpeechStatus>, state: 'absent' | 'downloading' | 'ready' = 'absent'): SpeechStatus => ({
  engine: 'local', sendsTo: null, gap: 'speech_no_model', model: 'balanced', auto: null, coming: false, suggested: null, keys: { openai: false, deepgram: false },
  models: [{ id: 'light', bytes: 60e6, state: 'absent', done: 0 }, { id: 'balanced', bytes: 190e6, state, done: state === 'downloading' ? 45e6 : 0 }], ...over,
})

const texts = readFileSync(join(import.meta.dirname, '../src/renderer/src/modules/dictation/index.tsx'), 'utf8')

describe('what dictation still needs', () => {
  it.each([
    ['nothing', status({ gap: null }, 'ready'), null],
    ['a model that nobody is fetching', status({}), { say: 'download', size: '190 MB', act: 'download' }],
    ['a model that is on its way', status({}, 'downloading'), { say: 'getting', done: '45 MB', size: '190 MB', act: null }],
    ['the app is about to fetch it', status({ auto: { model: 'balanced', next: null, state: 'getting' } }), { say: 'getting', done: '0 MB', act: null }],
    ['no network', status({ auto: { model: 'balanced', next: null, state: 'waiting' } }), { say: 'waiting', act: null }],
    ['no room on the disk', status({ auto: { model: 'balanced', next: null, state: 'full' } }), { say: 'full', act: null }],
    ['the app gave up', status({ auto: { model: 'balanced', next: null, state: 'over' } }), { say: 'download', act: 'download' }],
    ['the app was fetching another model than the chosen one', status({ auto: { model: 'light', next: null, state: 'waiting' } }), { say: 'download', act: 'download' }],
    ['the key of the service', status({ engine: 'deepgram', gap: 'speech_key' }), { say: 'key', act: 'open' }],
    ['the address of the service', status({ engine: 'openai', gap: 'speech_address' }), { say: 'address', act: 'open' }],
    ['the program', status({ gap: 'speech_missing' }), { say: 'program', act: 'open' }],
  ])('%s', (_name, given, want) => {
    const got = missing(given)
    if (want === null) return expect(got).toBeNull()
    expect(got).toMatchObject(want)
    // said in both languages
    expect(texts.split(`'dictation.needs.${got!.say}': '`)).toHaveLength(3)
  })
})
