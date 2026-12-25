import { z } from 'zod'
import { aiContract, elsewhere } from '@shared/contracts/ai'
import { defineModule, type MainModule } from '../../core/module'
import { realHttp } from '../../lib/http'
import type { AccountDeps } from './account'
import type { Program } from './programs'
import { claudeCode } from './programs/claude'
import { openTerminal } from './programs/terminal'
import { Ai } from './service'

async function openInBrowser(url: string): Promise<void> {
  const { shell } = await import('electron')
  await shell.openExternal(url)
}

/** A factory, so tests can answer for the network, the browser and the providers' programs. */
export const aiModule = (deps: Partial<AccountDeps> = {}): MainModule => {
  let started: Program[] = []
  return defineModule({
  id: 'ai',
  settings: {
    /** `<provider>/<model>`; empty until a provider is connected */
    'ai.smart': z.string().max(300).default(''),
    'ai.fast': z.string().max(300).default(''),
    /** addresses that differ from the provider's own */
    'ai.urls': z.record(z.string(), z.string()).default({}),
    /** the person said Ollama runs here */
    'ai.ollama': z.boolean().default(false),
    /** how many tokens a model on the person's own server can hold; Ollama's own default on most computers */
    'ai.localWindow': z.number().int().min(2000).max(1_000_000).default(4096),
    /** this installation, as named to a service that registers each one, and the id it was given in return */
    'ai.chatgpt.host': z.string().max(100).default(''),
    'ai.chatgpt.client': z.string().max(300).default(''),
    /** the path that id was registered with, the only one it can come back to; those of before this was kept had the default */
    'ai.chatgpt.callback': z.enum(['/callback', '/auth/callback']).default('/callback'),
    /** the providers that answer through their own program */
    'ai.programs': z.record(z.string(), z.array(elsewhere)).default({}),
  },
  setup(ctx) {
    // a demo runs nothing that is on the computer
    const programs = deps.programs ?? { anthropic: ctx.fake ? claudeCode(async () => null) : claudeCode() }
    started = Object.values(programs)
    const ai = new Ai(ctx, () => ctx.broadcast(aiContract, 'changed', null), {
      http: deps.http ?? realHttp, open: deps.open ?? openInBrowser, terminal: deps.terminal ?? openTerminal,
      programs,
    }, () => ctx.broadcast(aiContract, 'refusedOnce', null))
    ctx.provide('ai', ai)
    ctx.handle(aiContract, {
      status: () => ai.status(),
      setKey: ({ provider, key }) => { ai.setKey(provider, key); return ai.status() },
      removeKey: async ({ provider }) => {
        const told = await ai.removeKey(provider)
        return { ...ai.status(), ...(told ? {} : { stillAllowed: true }) }
      },
      signIn: async ({ provider, another }) => {
        const told = await ai.signIn(provider, another)
        return { ...ai.status(), ...(told ? {} : { stillAllowed: true }) }
      },
      cancelSignIn: () => ai.cancelSignIn(),
      program: ({ provider }) => ai.program(provider),
      loginProgram: ({ provider }) => ai.loginProgram(provider),
      connectProgram: async ({ provider, accepted }) => { await ai.connectProgram(provider, accepted); return ai.status() },
      setUrl: ({ provider, url }) => { ai.setUrl(provider, url); return ai.status() },
      setModel: ({ tier, model }) => { ai.setModel(tier, model); return ai.status() },
      models: ({ provider }) => ai.models(provider),
      efforts: ({ model }) => ai.effortsOf(model),
      test: ({ provider, model }) => ai.test(provider, model),
    })
  },
  // a program still answering is ended, and what it wrote removed
  stop() { for (const program of started) program.stop() },
  })
}

export default aiModule()
