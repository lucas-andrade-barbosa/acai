import { createHttpServer } from './http.ts'
import { openApp } from './open.ts'
import { sweep } from './policy.ts'
import { routes } from './routes/index.ts'

const app = openApp()
const server = createHttpServer(app, routes)
const clean = () => { const removed = sweep(app); if (removed) app.log('retention removed shares', { count: removed }) }
clean()
setInterval(clean, 3_600_000).unref()
server.listen(app.config.port, app.config.host, () => app.log('listening', { port: app.config.port }))
if (!app.config.publicUrl.startsWith('https:') && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(app.config.publicUrl))
  app.log('warning: ACAI_PUBLIC_URL is not https, so passwords and notes cross the network in the clear')

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
  server.close(() => { app.db.close(); process.exit(0) })
  server.closeAllConnections()
})
