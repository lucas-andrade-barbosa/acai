import { app } from 'electron'
import { sharedFoldersModule } from './module'

export default sharedFoldersModule(() => app.getLocale())
