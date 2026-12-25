import { json, noContent, type Route } from '../http.ts'
import { deleteOffer, offerId, offerInput, offers, readOffer, saveOffer } from '../offers.ts'
import { requireRole } from '../workspaces.ts'
import { actor } from './workspaces.ts'

export const offerRoutes: Route[] = [
  { method: 'GET', path: '/api/v1/offers', run: ({ app, session }) => json(offers(app, session!.userId)) },
  { method: 'GET', path: '/api/v1/offers/:offer', run: ({ app, params, session }) => json(readOffer(app, params.offer!, session!.userId)) },
  {
    method: 'PUT', path: '/api/v1/workspaces/:ws/offers/:offer',
    run(call) {
      // membership first, so an outsider learns nothing from how the body is judged
      requireRole(call.app, call.params.ws!, call.session!.userId, 'member')
      return json(saveOffer(call.app, call.params.ws!, offerId.parse(call.params.offer), offerInput.parse(call.json), actor(call)))
    },
  },
  { method: 'DELETE', path: '/api/v1/offers/:offer', run(call) { deleteOffer(call.app, call.params.offer!, actor(call)); return noContent() } },
]
