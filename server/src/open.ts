import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createApp, type App } from './app.ts'
import { loadConfig, type Config } from './config.ts'
import { Db } from './db.ts'
import { MIGRATIONS } from './schema.ts'

const FILE = 'acai.sqlite'

/** Opens the data folder, made when there is none, and applies pending migrations. */
export function openApp(config: Config = loadConfig()): App {
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 })
  return createApp(config, new Db(join(config.dataDir, FILE), MIGRATIONS))
}

/** The same, for work on what is already there: a wrong folder is an error, not a new empty database. */
export function openExistingApp(config: Config = loadConfig()): App {
  if (!existsSync(join(config.dataDir, FILE))) throw new Error(`There is no database in ${resolve(config.dataDir)}: set ACAI_DATA to the server's data folder.`)
  return openApp(config)
}
