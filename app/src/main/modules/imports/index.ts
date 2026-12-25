import { BrowserWindow, dialog } from 'electron'
import { EXTENSIONS, importsModule } from './imports'

export default importsModule({
  async choose(senderId) {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.id === senderId)
    const options = { properties: ['openFile' as const, 'multiSelections' as const], filters: [{ name: 'Audio, video', extensions: EXTENSIONS }] }
    const { filePaths, canceled } = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return canceled ? [] : filePaths
  },
})
