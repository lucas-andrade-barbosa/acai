import { z } from 'zod'
import { tasksContract } from '@shared/contracts/tasks'
import { defineModule } from '../../core/module'
import { Tasks } from './service'

let tasks: Tasks | undefined
/** what a change of a note can mean for its tasks: its text, whether the model is done with it, and who was there */
const MATTERS = ['userDoc', 'aiDoc', 'status', 'people']

export default defineModule({
  id: 'tasks',
  settings: {
    /** the checkboxes written before there were tasks have been read */
    'tasks.read': z.boolean().default(false),
  },
  setup(ctx) {
    const changed = () => ctx.broadcast(tasksContract, 'changed', null)
    const service = tasks = new Tasks(ctx, changed)
    ctx.provide('tasks', service)
    ctx.handle(tasksContract, {
      list: (o) => service.list(o),
      update: ({ id, ...patch }) => service.update(id, patch),
      remove: ({ id }) => service.remove(id),
    })
    ctx.bus.on('note.updated', ({ id, fields, whole }) => { if (fields.some((f) => MATTERS.includes(f))) service.follow(id, whole) })
    ctx.bus.on('note.mentions', ({ id, field, was, now }) => service.renamed(id, field, was, now))
    ctx.bus.on('library.restored', () => { service.forget(); changed(); return service.catchUp() })
  },
  start(ctx) { if (!ctx.settings.get<boolean>('tasks.read')) void tasks?.catchUp() },
  stop: () => tasks?.leave(),
})
