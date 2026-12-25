import { ArrowDownUp } from 'lucide-react'
import { defineUi } from '../../core/module'
import { go } from '../../core/router'
import { Overlay } from './dialogs'
import { TransferPage } from './page'
import { strings } from './strings'

export default defineUi({
  id: 'transfer',
  settings: [{ id: 'transfer', label: 'transfer.page', icon: ArrowDownUp, order: 10, group: 'data', component: TransferPage, keywords: 'backup restaurar restore importar import exportar export' }],
  commands: [{ id: 'transfer.open', label: 'transfer.page', icon: ArrowDownUp, keywords: 'import export backup importar exportar restaurar', run: () => go('/settings/transfer') }],
  slots: { overlay: { order: 50, component: Overlay } },
  strings,
})
