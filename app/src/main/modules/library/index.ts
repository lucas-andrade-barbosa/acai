import { z } from 'zod'
import { libraryContract } from '@shared/contracts/library'
import { defineModule } from '../../core/module'
import { appLanguage } from '../../language'
import { Library } from './service'

export default defineModule({
  id: 'library',
  settings: { 'library.closed': z.array(z.string()).default([]), 'library.foldedFolders': z.array(z.string()).default([]) },
  setup(ctx) {
    const library = new Library(ctx.db, () => ctx.use('notes'), () => appLanguage(ctx.settings))
    ctx.provide('library', library)
    ctx.handle(libraryContract, { search: ({ query, limit, ...filter }) => library.find(query, filter, limit) })
  },
})
