import { notesContract } from '@shared/contracts/notes'
import { peopleContract } from '@shared/contracts/people'
import { defineModule } from '../../core/module'
import { MIGRATIONS, People, unmarked, type PeopleService } from './service'

declare module '../../core/module' { interface Services { people: PeopleService } }

export default defineModule({
  id: 'people',
  migrations: MIGRATIONS,
  setup(ctx) {
    const n = unmarked(ctx.db)
    if (n) ctx.log.info('more than one record was marked as "me": the oldest keeps the mark', { unmarked: n })
    const changed = () => ctx.broadcast(peopleContract, 'changed', null)
    const people = new People(ctx.db, (noteIds) => {
      changed()
      // only a redraw for open notes: nothing in them was edited, so no `note.updated` on the bus
      if (noteIds.length) ctx.broadcast(notesContract, 'changed', { ids: noteIds })
    }, (ids) => ctx.use('notes').refreshMentions(ids))
    ctx.provide('people', people)
    // attendees added to a note may be new people
    ctx.bus.on('note.updated', ({ fields }) => { if (fields.includes('people')) changed() })
    ctx.bus.on('library.restored', changed)
    ctx.handle(peopleContract, {
      list: (i) => people.list(i),
      get: ({ id }) => people.detail(id),
      create: (i) => people.create(i),
      save: ({ id, ...patch }) => people.save(id, patch),
      delete: ({ id }) => people.delete(id),
      merge: ({ keep, remove }) => people.merge(keep, remove),
      setMe: ({ id, me }) => people.setMe(id, me),
      duplicates: () => people.duplicates(),
      keepSeparate: ({ ids }) => people.keepSeparate(ids),
      companies: (i) => people.companies(i),
      company: ({ id }) => people.company(id),
      createCompany: (i) => people.createCompany(i),
      saveCompany: ({ id, ...patch }) => people.saveCompany(id, patch),
      deleteCompany: ({ id }) => people.deleteCompany(id),
      mergeCompanies: ({ keep, remove }) => people.mergeCompanies(keep, remove),
    })
  },
})
