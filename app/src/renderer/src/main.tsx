import './styles/app.css'
import './core/strings'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { appContract } from '@shared/contracts/app'
import { client } from './core/api'
import { watchFocusRing } from './core/focus-ring'
import { setSystemLocale } from './core/i18n'
import { setPlatform } from './core/platform'
import { loadSettings } from './core/settings'
import { Shell } from './shell'

const [info] = await Promise.all([client(appContract).info(), loadSettings()])
setSystemLocale(info.locale)
setPlatform(info.platform)
watchFocusRing()
createRoot(document.getElementById('root')!).render(<StrictMode><Shell /></StrictMode>)
