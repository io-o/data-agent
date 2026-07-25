import { Hono } from 'hono'
import { cors } from 'hono/cors'
import {
  createChatRoutes,
  type ChatRoutesDependencies,
} from './routes/chat'
import { createFilesRoutes } from './routes/files'
import { createSkillsRoutes } from './routes/skills'
import { createAuthRoutes, requireAuth } from './routes/auth'
import { createConversationRoutes } from './routes/conversations'
import type { AuthEnv } from './auth-context'

export type AppDependencies = ChatRoutesDependencies

export function createApp(dependencies: AppDependencies = {}): Hono<AuthEnv> {
  const app = new Hono<AuthEnv>()

  app.use(
    '*',
    cors({
      origin: ['http://localhost:5173'],
      allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Accept'],
      credentials: true,
    }),
  )

  app.route('/api/auth', createAuthRoutes())
  app.use('/api/*', requireAuth)
  app.route('/api', createConversationRoutes())
  app.route('/api', createFilesRoutes())
  app.route('/api', createSkillsRoutes())
  app.route('/api', createChatRoutes(dependencies))

  return app
}

export default createApp()
