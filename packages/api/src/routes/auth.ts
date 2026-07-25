import { Hono, type Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { createMiddleware } from 'hono/factory'
import { zValidator } from '@hono/zod-validator'
import {
  loginRequestSchema,
  registerRequestSchema,
  type AuthResponse,
} from '@data-agent/shared'
import type { AuthEnv } from '../auth-context'
import {
  createLoginSession,
  deleteLoginSession,
  getUserBySessionToken,
  registerUser,
  verifyUser,
} from '../services/auth'

const SESSION_COOKIE = 'data_agent_session'

function setSessionCookie(
  c: Context,
  session: { token: string; expiresAt: number },
): void {
  setCookie(c, SESSION_COOKIE, session.token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    expires: new Date(session.expiresAt),
  })
}

function clearSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE, { path: '/' })
}

function authenticate(c: Context): ReturnType<typeof getUserBySessionToken> {
  const token = getCookie(c, SESSION_COOKIE)
  return token ? getUserBySessionToken(token) : undefined
}

export const requireAuth = createMiddleware<AuthEnv>(async (c, next) => {
  const user = authenticate(c)
  if (!user) return c.json({ error: '请先登录' }, 401)
  c.set('user', user)
  await next()
})

export function createAuthRoutes(): Hono<AuthEnv> {
  const app = new Hono<AuthEnv>()

  app.post('/register', zValidator('json', registerRequestSchema), async (c) => {
    try {
      const request = c.req.valid('json')
      const user = await registerUser(request.username, request.password)
      setSessionCookie(c, createLoginSession(user.id))
      return c.json({ user } satisfies AuthResponse, 201)
    } catch (error) {
      const duplicate = error instanceof Error && error.message === '用户名已存在'
      return c.json(
        { error: duplicate ? '用户名已存在' : '注册失败' },
        duplicate ? 409 : 500,
      )
    }
  })

  app.post('/login', zValidator('json', loginRequestSchema), async (c) => {
    const request = c.req.valid('json')
    const user = await verifyUser(request.username, request.password)
    if (!user) return c.json({ error: '用户名或密码错误' }, 401)
    setSessionCookie(c, createLoginSession(user.id))
    return c.json({ user } satisfies AuthResponse)
  })

  app.use('*', requireAuth)

  app.get('/me', (c) => {
    return c.json({ user: c.get('user') } satisfies AuthResponse)
  })

  app.post('/logout', (c) => {
    const token = getCookie(c, SESSION_COOKIE)
    if (token) deleteLoginSession(token)
    clearSessionCookie(c)
    return c.json({ success: true })
  })

  return app
}
