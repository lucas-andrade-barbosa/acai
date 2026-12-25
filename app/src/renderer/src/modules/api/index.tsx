import { Braces, Cable } from 'lucide-react'
import { defineUi } from '../../core/module'
import { go } from '../../core/router'
import { AssistantNews, AssistantsPage } from './assistants'
import { ApiPage } from './page'
import { strings } from './strings'

export default defineUi({
  id: 'api',
  settings: [{ id: 'api', label: 'api.page', icon: Braces, order: 20, group: 'data', component: ApiPage }, { id: 'assistants', label: 'mcp.page', icon: Cable, order: 21, group: 'data', component: AssistantsPage }],
  commands: [{ id: 'api.open', label: 'api.page', icon: Braces, keywords: 'api token curl http script integração integration', run: () => go('/settings/api') }, { id: 'mcp.open', label: 'mcp.page', icon: Cable, keywords: 'mcp claude cursor assistente assistant conectar connect', run: () => go('/settings/assistants') }],
  slots: { overlay: { order: 20, component: AssistantNews } },
  strings,
})
