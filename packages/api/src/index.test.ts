import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closePersistenceForTests } from './db'
import { createApp } from './index'

let dataDir = ''

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'data-agent-index-'))
  process.env.DATA_AGENT_DATA_DIR = dataDir
})

afterEach(() => {
  closePersistenceForTests()
  delete process.env.DATA_AGENT_DATA_DIR
  rmSync(dataDir, { recursive: true, force: true })
})

describe('app routes', () => {
  it('mounts resource routes and sends regular chat through the agent runner', async () => {
    const app = createApp({
      generalAgentStreamRunner: async function* () {
        yield 'agent response'
      },
    })
    const registerResponse = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'password123' }),
    })
    const cookie = registerResponse.headers.get('set-cookie')?.split(';')[0] ?? ''

    const chatResponse = await app.request('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        messages: [{ role: 'user', text: 'hello' }],
      }),
    })
    expect(chatResponse.status).toBe(200)
    await expect(chatResponse.json()).resolves.toEqual({
      text: 'agent response',
    })

    const fileResponse = await app.request('/api/files/missing', {
      headers: { Cookie: cookie },
    })
    expect(fileResponse.status).toBe(404)
  })
})
