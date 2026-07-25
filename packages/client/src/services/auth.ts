import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import type { AuthUser } from '@data-agent/shared'
import { getPersistence } from '../db'

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
const scryptAsync = promisify(scrypt)

type UserRow = {
  id: string
  username: string
  password_hash: string
  password_salt: string
}

function normalizeUsername(username: string): string {
  return username.trim().toLocaleLowerCase('en-US')
}

async function hashPassword(password: string, salt: string): Promise<string> {
  const value = (await scryptAsync(password, salt, 64)) as Buffer
  return value.toString('base64')
}

function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export async function registerUser(
  username: string,
  password: string,
): Promise<AuthUser> {
  const id = randomUUID()
  const salt = randomBytes(16).toString('base64')
  const passwordHash = await hashPassword(password, salt)
  try {
    getPersistence().database
      .prepare(
        `INSERT INTO users
          (id, username, normalized_username, password_hash, password_salt, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, username.trim(), normalizeUsername(username), passwordHash, salt, Date.now())
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'SQLITE_CONSTRAINT_UNIQUE'
    ) {
      throw new Error('用户名已存在')
    }
    throw error
  }
  return { id, username: username.trim() }
}

export async function verifyUser(
  username: string,
  password: string,
): Promise<AuthUser | undefined> {
  const row = getPersistence().database
    .prepare(
      `SELECT id, username, password_hash, password_salt
       FROM users WHERE normalized_username = ?`,
    )
    .get(normalizeUsername(username)) as UserRow | undefined
  if (!row) return undefined

  const actual = Buffer.from(await hashPassword(password, row.password_salt), 'base64')
  const expected = Buffer.from(row.password_hash, 'base64')
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return undefined
  }
  return { id: row.id, username: row.username }
}

export function createLoginSession(userId: string): {
  token: string
  expiresAt: number
} {
  const token = randomBytes(32).toString('base64url')
  const expiresAt = Date.now() + SESSION_TTL_MS
  getPersistence().database
    .prepare(
      `INSERT INTO auth_sessions (token_hash, user_id, expires_at, created_at)
       VALUES (?, ?, ?, ?)`,
    )
    .run(hashSessionToken(token), userId, expiresAt, Date.now())
  return { token, expiresAt }
}

export function deleteLoginSession(token: string): void {
  getPersistence().database
    .prepare('DELETE FROM auth_sessions WHERE token_hash = ?')
    .run(hashSessionToken(token))
}

export function getUserBySessionToken(token: string): AuthUser | undefined {
  const now = Date.now()
  const database = getPersistence().database
  database.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(now)
  return database
    .prepare(
      `SELECT users.id, users.username
       FROM auth_sessions
       JOIN users ON users.id = auth_sessions.user_id
       WHERE auth_sessions.token_hash = ? AND auth_sessions.expires_at > ?`,
    )
    .get(hashSessionToken(token), now) as AuthUser | undefined
}
