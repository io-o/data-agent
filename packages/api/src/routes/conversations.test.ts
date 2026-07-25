import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closePersistenceForTests } from '../db'
import { createApp } from '../index'

let dataDir = ''

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'data-agent-conversations-'))
  process.env.DATA_AGENT_DATA_DIR = dataDir
})

afterEach(() => {
  closePersistenceForTests()
  delete process.env.DATA_AGENT_DATA_DIR
  rmSync(dataDir, { recursive: true, force: true })
})

describe('conversation API', () => {
  it('requires login and lets a registered user create a conversation', async () => {
    const app = createApp()

    const anonymousResponse = await app.request('/api/conversations')
    expect(anonymousResponse.status).toBe(401)

    const registerResponse = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'password123' }),
    })
    expect(registerResponse.status, await registerResponse.clone().text()).toBe(201)
    const cookie = registerResponse.headers.get('set-cookie')?.split(';')[0]
    expect(cookie).toBeTruthy()

    const createResponse = await app.request('/api/conversations', {
      method: 'POST',
      headers: { Cookie: cookie ?? '' },
    })
    expect(createResponse.status).toBe(201)
    const created = await createResponse.json()

    const listResponse = await app.request('/api/conversations', {
      headers: { Cookie: cookie ?? '' },
    })
    expect(listResponse.status).toBe(200)
    await expect(listResponse.json()).resolves.toEqual({
      conversations: [created],
    })
  })

  it('isolates conversations by user and lets the owner delete one', async () => {
    const app = createApp()
    const register = async (username: string): Promise<string> => {
      const response = await app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password: 'password123' }),
      })
      return response.headers.get('set-cookie')?.split(';')[0] ?? ''
    }
    const aliceCookie = await register('alice')
    const bobCookie = await register('bobby')
    const createResponse = await app.request('/api/conversations', {
      method: 'POST',
      headers: { Cookie: aliceCookie },
    })
    const conversation = await createResponse.json() as { id: string }

    const otherUserResponse = await app.request(
      `/api/conversations/${conversation.id}`,
      { headers: { Cookie: bobCookie } },
    )
    expect(otherUserResponse.status).toBe(404)

    const detailResponse = await app.request(
      `/api/conversations/${conversation.id}`,
      { headers: { Cookie: aliceCookie } },
    )
    expect(detailResponse.status).toBe(200)
    await expect(detailResponse.json()).resolves.toMatchObject({
      conversation: { id: conversation.id },
      messages: [],
      file: null,
    })

    const deleteResponse = await app.request(
      `/api/conversations/${conversation.id}`,
      { method: 'DELETE', headers: { Cookie: aliceCookie } },
    )
    expect(deleteResponse.status).toBe(200)
    await expect(deleteResponse.json()).resolves.toEqual({ success: true })
  })
})
