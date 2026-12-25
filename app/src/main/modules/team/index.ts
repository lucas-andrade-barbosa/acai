import { teamContract } from '@shared/contracts/team'
import { defineModule } from '../../core/module'
import { Team } from './team'

export default defineModule({
  id: 'team',
  migrations: [{
    // which text of the person came from which offer, at which version, and a hash of its words as they were taken
    id: 'team/001-copies',
    sql: 'CREATE TABLE team_copies (offer_id TEXT PRIMARY KEY, kind TEXT NOT NULL, item_id TEXT NOT NULL, version INTEGER NOT NULL, words TEXT NOT NULL);',
  }],
  setup(ctx) {
    const team = new Team(ctx, () => ctx.broadcast(teamContract, 'changed', null))
    ctx.handle(teamContract, {
      list: () => team.list(),
      groups: ({ workspaceId }) => team.groups(workspaceId),
      offer: (o) => team.offer(o),
      remove: ({ id }) => team.remove(id),
      read: ({ id }) => team.read(id),
      take: (o) => team.take(o),
    })
    ctx.bus.on('library.restored', () => team.forget())
  },
  start(ctx) { ctx.use('server').onChange(() => ctx.broadcast(teamContract, 'changed', null)) },
})
