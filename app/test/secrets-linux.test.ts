/** Keys on Linux, with and without a key store. */
import { afterEach, describe, expect, it } from 'vitest'
import { linuxCipher, type KeyStore } from '@main/core/secrets-linux'
import { Db } from '@main/core/db'
import { Secrets } from '@main/core/secrets'

/** as Electron behaves on Linux: `v10` is the fixed password, `v11` a key from the key store */
function keyStore(backend: 'basic_text' | 'gnome_libsecret', { open = true } = {}) {
  let plain = false
  const usable = (): boolean => backend === 'basic_text' ? plain : open
  return {
    getSelectedStorageBackend: () => backend,
    setUsePlainTextEncryption: (on) => { plain = on },
    isEncryptionAvailable: usable,
    encryptString: (text) => {
      if (!usable()) throw new Error('Encryption is not available.')
      return Buffer.from((backend === 'basic_text' ? 'v10' : 'v11') + text)
    },
    decryptString: (data) => {
      const mark = data.subarray(0, 3).toString()
      // the fixed password is always known, the key store's key only while it is open
      if (mark === 'v11' && !(backend === 'gnome_libsecret' && open)) throw new Error('Decryption is not available.')
      if (mark === 'v10' && !usable() && backend === 'basic_text') throw new Error('Decryption is not available.')
      return data.subarray(3).toString()
    },
  } satisfies KeyStore
}

let db: Db | undefined
afterEach(() => { db?.close(); db = undefined })
const open = (): Db => {
  db = new Db(':memory:')
  return db
}
const kept = (d: Db, key: string): string => Buffer.from(d.get<{ value: Uint8Array }>('SELECT value FROM secrets WHERE key = :key', { key })!.value).toString()

describe('with a key store', () => {
  it('keeps the key with it and warns of nothing', () => {
    const d = open(), secrets = new Secrets(d, linuxCipher(keyStore('gnome_libsecret')))
    secrets.set('ai', 'invented')
    expect(kept(d, 'ai')).toBe('v11invented')
    expect(secrets.get('ai')).toBe('invented')
    expect(secrets.weak()).toBe(false)
  })
  it('that is locked or refused saves nothing and says why', () => {
    const secrets = new Secrets(open(), linuxCipher(keyStore('gnome_libsecret', { open: false })))
    expect(() => secrets.set('ai', 'invented')).toThrow(expect.objectContaining({ code: 'key_store_refused' }))
    expect(secrets.has('ai')).toBe(false)
  })
  it('keeps again what was kept weakly before', () => {
    const d = open()
    new Secrets(d, linuxCipher(keyStore('basic_text'))).set('ai', 'invented')
    const secrets = new Secrets(d, linuxCipher(keyStore('gnome_libsecret')))
    expect(secrets.get('ai')).toBe('invented')
    expect(kept(d, 'ai')).toBe('v11invented')
  })
  it('that is closed leaves the weak one as it was', () => {
    const d = open()
    new Secrets(d, linuxCipher(keyStore('basic_text'))).set('ai', 'invented')
    new Secrets(d, linuxCipher(keyStore('gnome_libsecret', { open: false }))).get('ai')
    expect(kept(d, 'ai')).toBe('v10invented')
  })
})

describe('without a key store', () => {
  it('still keeps the key, and says the protection is weak', () => {
    const d = open(), secrets = new Secrets(d, linuxCipher(keyStore('basic_text')))
    secrets.set('ai', 'invented')
    expect(kept(d, 'ai')).toBe('v10invented')
    expect(secrets.get('ai')).toBe('invented')
    expect(secrets.weak()).toBe(true)
  })
})
