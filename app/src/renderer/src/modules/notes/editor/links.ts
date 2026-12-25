import { appContract } from '@shared/contracts/app'
import { client } from '../../../core/api'
import { go } from '../../../core/router'
import { toastError } from '../../../ui'

/** `acai:/note/<id>?panel=transcript` goes somewhere in the app; anything else opens in the person's browser. */
export function openLink(href: string): void {
  const inside = /^acai:\/{0,2}(\/.*)$/i.exec(href)
  if (inside) go(inside[1]!)
  else client(appContract).openExternal({ url: href }).catch(toastError)
}
