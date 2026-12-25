import { AppError } from '@shared/contract'
import type { Cipher } from './secrets'

/** the part of Electron's safeStorage used here */
export interface KeyStore {
  getSelectedStorageBackend(): string
  setUsePlainTextEncryption(on: boolean): void
  isEncryptionAvailable(): boolean
  encryptString(text: string): Buffer
  decryptString(data: Buffer): string
}

const refused = (): AppError => new AppError('key_store_refused', 'The system key store is locked, refused or missing, so the key was not saved.')

/**
 * GNOME Keyring or KWallet, when the desktop has one. Where Electron finds none (`basic_text`) the key is still kept,
 * with the fixed password Electron offers for this, and the screens say so.
 */
export function linuxCipher(store: KeyStore): Cipher {
  const weak = (): boolean => store.getSelectedStorageBackend() === 'basic_text'
  // asked late: the backend is only known once the app is ready
  const available = (): boolean => {
    if (weak()) store.setUsePlainTextEncryption(true)
    return store.isEncryptionAvailable()
  }
  return {
    weak, available, refused,
    encrypt: (text) => {
      available()
      try { return store.encryptString(text) } catch { throw refused() }
    },
    decrypt: (data) => { available(); return store.decryptString(data) },
    // `v10` marks the fixed password, `v11` a key from the key store
    outdated: (data) => !weak() && data.subarray(0, 3).toString() === 'v10' && available(),
  }
}
