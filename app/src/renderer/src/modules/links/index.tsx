import { useEffect } from 'react'
import { linksContract } from '@shared/contracts/links'
import { client } from '../../core/api'
import { defineUi } from '../../core/module'
import { toastError } from '../../ui'

const links = client(linksContract)

/** Draws nothing. Mounted with the main window only, it tells main that "go to" events now have someone to hear them. */
function Ready() {
  useEffect(() => { void links.ready().catch(toastError) }, [])
  return null
}

export default defineUi({ id: 'links', slots: { overlay: { order: 0, component: Ready } } })
