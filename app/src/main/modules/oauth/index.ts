import { z } from 'zod'
import { oauthContract } from '@shared/contracts/oauth'
import { defineModule, type MainModule } from '../../core/module'
import { publisher as built, type Publisher } from '../../publisher'
import type { SignInClient } from '../../services'

/** A factory, so tests can stand for a build that has the publisher's clients, or has not. */
export const oauthModule = (publisher: Publisher = built): MainModule => defineModule({
  id: 'oauth',
  settings: {
    'oauth.google.clientId': z.string().default(''),
    'oauth.microsoft.clientId': z.string().default(''),
    'oauth.microsoft.tenant': z.string().default('common'),
  },
  setup(ctx) {
    type Provider = 'google' | 'microsoft'
    const ownId = (provider: Provider): string => ctx.settings.get<string>(`oauth.${provider}.clientId`)
    const own = (provider: Provider): SignInClient | null => {
      const clientId = ownId(provider)
      if (!clientId) return null
      return { clientId, clientSecret: provider === 'google' ? ctx.secrets.get('oauth.google.clientSecret') : null, tenant: ctx.settings.get<string>('oauth.microsoft.tenant') }
    }
    const published = (provider: Provider): SignInClient | null => {
      if (provider === 'google') return publisher.google && { clientId: publisher.google.clientId, clientSecret: publisher.google.clientSecret, tenant: 'common' }
      // a directory the person typed belongs to an app of their own
      return publisher.microsoft && { clientId: publisher.microsoft.clientId, clientSecret: null, tenant: 'common' }
    }
    const current = (provider: Provider): SignInClient | null => own(provider) ?? published(provider)
    ctx.provide('signInClients', {
      current,
      issuer: (provider, clientId) => {
        const mine = own(provider)
        // an access saved before its client was written down came from the person's own: there was no other
        if (clientId === undefined || clientId === mine?.clientId) return mine
        const theirs = published(provider)
        return clientId === theirs?.clientId ? theirs : null
      },
    })
    ctx.handle(oauthContract, {
      status: () => ({
        google: {
          clientId: ownId('google'), hasSecret: ctx.secrets.has('oauth.google.clientSecret'), ready: ctx.fake || !!current('google'),
          warns: !ctx.fake && !ownId('google') && !!publisher.google && !publisher.google.verified,
        },
        microsoft: { clientId: ownId('microsoft'), tenant: ctx.settings.get<string>('oauth.microsoft.tenant'), ready: ctx.fake || !!current('microsoft') },
      }),
      save: ({ provider, clientId, clientSecret, tenant }) => {
        const changed = ownId(provider) !== clientId
        ctx.settings.set(`oauth.${provider}.clientId`, clientId)
        if (provider === 'google') {
          if (clientSecret && clientId) ctx.secrets.set('oauth.google.clientSecret', clientSecret)
          // a secret belongs to its client: another client's must not be sent with this one
          else if (!clientId || changed) ctx.secrets.delete('oauth.google.clientSecret')
        } else if (tenant !== undefined) ctx.settings.set('oauth.microsoft.tenant', tenant || 'common')
      },
    })
  },
})

export default oauthModule()
