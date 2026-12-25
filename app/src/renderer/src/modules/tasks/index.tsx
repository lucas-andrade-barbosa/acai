import { ListChecks } from 'lucide-react'
import { defineUi } from '../../core/module'
import { go } from '../../core/router'
import { TasksPage } from './page'
import { strings } from './strings'

export default defineUi({
  id: 'tasks',
  routes: [{ path: '/tasks', component: TasksPage }],
  nav: [{ id: 'tasks', label: 'tasks.title', icon: ListChecks, path: '/tasks', order: 10 }],
  commands: [{ id: 'tasks.open', label: 'tasks.title', icon: ListChecks, run: () => go('/tasks') }],
  strings,
})
