import { Blocks } from 'lucide-react'
import { defineUi } from '../../core/module'
import { go } from '../../core/router'
import { ToolServersPage } from './page'
import { strings } from './strings'

export default defineUi({
  id: 'tool-servers',
  settings: [{ id: 'chat-tools', label: 'toolServers.page', icon: Blocks, order: 12, group: 'app', component: ToolServersPage, keywords: 'mcp servidor server ferramenta tool integração integration' }],
  commands: [{ id: 'toolServers.open', label: 'toolServers.page', icon: Blocks, keywords: 'mcp servidor server ferramenta tool conectar connect', run: () => go('/settings/chat-tools') }],
  strings,
})
