/** What only whoever runs the server can do, from its own machine. */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { emailSchema, nameSchema, signInLink } from './accounts.ts'
import type { App } from './app.ts'
import { HttpError } from './errors.ts'
import { openApp, openExistingApp } from './open.ts'
import { createWorkspace, invite } from './workspaces.ts'

const USAGE = `Usage:
  cli.ts create-workspace <name> <owner email>   new workspace; prints (or emails) the owner's invitation
  cli.ts sign-in-link <email>                    one-time sign-in link, to recover an account
  cli.ts workspaces                              ids and names
  cli.ts invite-owner <workspace id> <email>     another owner invitation, when the first one was lost or expired
  cli.ts backup <file>                           a consistent copy of the database, while the server runs
`

const operator = { id: null, label: 'operator', ip: '' }
const [command = '', ...args] = process.argv.slice(2)

function emailAt(index: number): string {
  const email = emailSchema.safeParse(args[index])
  if (!email.success) throw new Error(args[index] ? `"${args[index]}" is not an email address (a name with spaces goes in quotes).` : 'An email address is missing.')
  return email.data
}

/** Each reads its arguments first, and only then opens the database. */
const COMMANDS = new Map<string, () => Promise<void> | void>([
  ['create-workspace', () => {
    const name = nameSchema.safeParse(args[0])
    if (!name.success) throw new Error('A workspace needs a name of up to 100 characters.')
    const email = emailAt(1)
    return using(openApp, async (app) => {
      const made = await invite(app, { workspaceId: createWorkspace(app, name.data), email, role: 'owner', actor: operator })
      console.log(made.link ? `Open this link to become the owner of "${name.data}" (valid for 7 days):\n${made.link}` : `The invitation was emailed to ${email}.`)
    })
  }],
  ['sign-in-link', () => {
    const email = emailAt(0)
    return using(openExistingApp, (app) => console.log(signInLink(app, email) ?? 'There is no account with that email.'))
  }],
  ['workspaces', () => using(openExistingApp, (app) => {
    for (const w of app.db.all<{ id: string; name: string }>('SELECT id, name FROM workspaces ORDER BY name')) console.log(`${w.id}  ${w.name}`)
  })],
  ['invite-owner', () => {
    const workspaceId = args[0] ?? '', email = emailAt(1)
    return using(openExistingApp, async (app) => {
      if (!app.db.get('SELECT 1 FROM workspaces WHERE id = :workspaceId', { workspaceId })) throw new Error('There is no workspace with that id: see "cli.ts workspaces".')
      const made = await invite(app, { workspaceId, email, role: 'owner', actor: operator })
      console.log(made.link ? `Open this link to become an owner (valid for 7 days):\n${made.link}` : `The invitation was emailed to ${email}.`)
    })
  }],
  ['backup', () => {
    if (!args[0]) throw new Error('Name the file to write.')
    const file = resolve(args[0])
    if (existsSync(file)) throw new Error(`${file} already exists: name a new file.`)
    return using(openExistingApp, (app) => {
      app.db.run('VACUUM INTO :file', { file })
      console.log(`Copied to ${file}. It holds everything on the server: keep it as safe as the server itself.`)
    })
  }],
])

async function using(open: () => App, work: (app: App) => Promise<void> | void): Promise<void> {
  const app = open()
  try { await work(app) } finally { app.db.close() }
}

const REFUSED: Record<string, string> = {
  already_member: 'That person is already in the workspace.',
  mail_failed: 'The invitation could not be emailed: check ACAI_SMTP_URL.',
}

/** What went wrong, in a sentence, when it is something whoever typed the command can mend. A fault of ours is thrown on, with its trace. */
function sentence(e: unknown): string {
  if (e instanceof HttpError && REFUSED[e.code]) return REFUSED[e.code]!
  // our own messages are plain errors; those of the system and of SQLite carry a code
  if (e instanceof Error && !(e instanceof HttpError) && (e.constructor === Error || 'code' in e)) return e.message
  throw e
}

const run = COMMANDS.get(command)
if (!run) {
  console.log(USAGE)
  process.exitCode = 1
} else {
  try { await run() } catch (e) {
    console.error(sentence(e))
    process.exitCode = 1
  }
}
