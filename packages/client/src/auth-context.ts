import type { Context } from 'hono'
import type { AuthUser } from '@data-agent/shared'

export type AuthEnv = {
  Variables: {
    user: AuthUser
  }
}

export function getAuthenticatedUser(c: Context<AuthEnv>): AuthUser {
  return c.get('user')
}
