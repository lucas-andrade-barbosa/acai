import { toolServersContract } from '@shared/contracts/tool-servers'
import { defineModule, type MainModule } from '../../core/module'
import { realHttp, type Http } from '../../lib/http'
import { LIMITS, MIGRATIONS, ToolServers } from './service'
import { standIn } from './standin'

const here = (url: string): boolean => new URL(url).protocol === 'http:'

/** A factory, so tests can stand in for the network and wait less. */
export function toolServersModule(deps: { http?: Http; limits?: Partial<typeof LIMITS> } = {}): MainModule {
  return defineModule({
    id: 'tool-servers',
    migrations: MIGRATIONS,
    setup(ctx) {
      // a demo reaches this computer at most
      const http: Http = deps.http ?? ((url, init) => (ctx.fake && !here(url) ? standIn : realHttp)(url, init))
      const servers = new ToolServers(ctx, http, () => ctx.broadcast(toolServersContract, 'changed', null), { ...LIMITS, ...deps.limits })
      ctx.provide('toolServers', servers)
      ctx.bus.on('library.restored', () => servers.restored())
      ctx.handle(toolServersContract, {
        list: () => servers.list(),
        add: (o) => servers.add(o),
        look: ({ id }) => servers.look(id),
        setKey: ({ id, key }) => servers.setKey(id, key),
        setTool: (o) => servers.setTool(o),
        remove: ({ id }) => servers.remove(id),
      })
    },
  })
}

export default toolServersModule()
