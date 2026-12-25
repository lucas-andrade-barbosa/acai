import { Users } from 'lucide-react'
import { defineUi } from '../../core/module'
import { go } from '../../core/router'
import { NotePeople } from './chips'
import { CompanyScreen, PersonScreen } from './detail'
import { PeoplePage } from './page'
import { strings } from './strings'

export default defineUi({
  id: 'people',
  routes: [{ path: '/people', component: PeoplePage }, { path: '/person/:id', component: PersonScreen }, { path: '/company/:id', component: CompanyScreen }],
  nav: [{ id: 'people', label: 'people.title', icon: Users, path: '/people', order: 20 }],
  commands: [{ id: 'people.open', label: 'people.title', icon: Users, run: () => go('/people') }],
  slots: { noteHeader: { order: 20, component: NotePeople } },
  strings,
})
