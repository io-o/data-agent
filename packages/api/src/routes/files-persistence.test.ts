import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../services/embeddings', () => ({
  embedTexts: async (texts: string[]) => texts.map(() => [1, 0]),
}))

import { closePersistenceForTests } from '../db'
import { createApp } from '../index'
import {
  clearFileIngestStoreForTests,
  getFileRecord,
  restoreFileIndexes,
} from '../services/file-ingest'
import {
  clearWorkbookStoreForTests,
  commitWorkbookCellEdit,
} from '../services/workbook-store'
import { createXlsxFixture } from '../test/xlsx-fixture'

let dataDir = ''

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'data-agent-files-'))
  process.env.DATA_AGENT_DATA_DIR = dataDir
})

afterEach(() => {
  closePersistenceForTests()
  clearFileIngestStoreForTests()
  clearWorkbookStoreForTests()
  delete process.env.DATA_AGENT_DATA_DIR
  rmSync(dataDir, { recursive: true, force: true })
})

describe('conversation file API', () => {
  it('restores an owned workbook from disk and hides it from other users', async () => {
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
    const createResponse = await app.request('/api/conversations', {
      method: 'POST',
      headers: { Cookie: aliceCookie },
    })
    const conversation = await createResponse.json() as { id: string }
    const form = new FormData()
    form.append('conversationId', conversation.id)
    form.append('file', new File([createXlsxFixture()], 'book.xlsx'))

    const uploadResponse = await app.request('/api/files', {
      method: 'POST',
      headers: { Cookie: aliceCookie },
      body: form,
    })
    expect(uploadResponse.status).toBe(200)
    const uploaded = await uploadResponse.json() as {
      fileId: string
      conversationId?: string
    }
    expect(uploaded.conversationId).toBe(conversation.id)

    clearWorkbookStoreForTests()
    clearFileIngestStoreForTests()
    closePersistenceForTests()
    await restoreFileIndexes()
    expect(getFileRecord(uploaded.fileId)?.status).toBe('completed')

    const restoredResponse = await app.request(
      `/api/conversations/${conversation.id}`,
      { headers: { Cookie: aliceCookie } },
    )
    expect(restoredResponse.status).toBe(200)
    await expect(restoredResponse.json()).resolves.toMatchObject({
      file: {
        fileId: uploaded.fileId,
        conversationId: conversation.id,
        fileName: 'book.xlsx',
        sheetNames: ['Data', 'Other'],
      },
    })

    const bobCookie = await register('bobby')
    const hiddenResponse = await app.request(`/api/files/${uploaded.fileId}`, {
      headers: { Cookie: bobCookie },
    })
    expect(hiddenResponse.status).toBe(404)

    const bobConversationResponse = await app.request('/api/conversations', {
      method: 'POST',
      headers: { Cookie: bobCookie },
    })
    const bobConversation = await bobConversationResponse.json() as { id: string }
    const hiddenChatResponse = await app.request('/api/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: bobCookie },
      body: JSON.stringify({
        key: 'data-agent',
        fileId: uploaded.fileId,
        conversationId: bobConversation.id,
        messages: [{ role: 'user', content: '读取这个文件' }],
      }),
    })
    expect(hiddenChatResponse.status).toBe(404)
  })

  it('starts a new conversation when uploading another workbook', async () => {
    const app = createApp()
    const registerResponse = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'password123' }),
    })
    const cookie = registerResponse.headers.get('set-cookie')?.split(';')[0] ?? ''
    const createResponse = await app.request('/api/conversations', {
      method: 'POST',
      headers: { Cookie: cookie },
    })
    const conversation = await createResponse.json() as { id: string }
    const upload = async (name: string) => {
      const form = new FormData()
      form.append('conversationId', conversation.id)
      form.append('file', new File([createXlsxFixture()], name))
      const response = await app.request('/api/files', {
        method: 'POST',
        headers: { Cookie: cookie },
        body: form,
      })
      return response.json() as Promise<{ conversationId: string }>
    }

    const first = await upload('first.xlsx')
    const second = await upload('second.xlsx')
    expect(first.conversationId).toBe(conversation.id)
    expect(second.conversationId).not.toBe(conversation.id)
  })

  it('does not bind an invalid workbook to the conversation', async () => {
    const app = createApp()
    const registerResponse = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'password123' }),
    })
    const cookie = registerResponse.headers.get('set-cookie')?.split(';')[0] ?? ''
    const createResponse = await app.request('/api/conversations', {
      method: 'POST',
      headers: { Cookie: cookie },
    })
    const conversation = await createResponse.json() as { id: string }
    const upload = async (bytes: Buffer) => {
      const form = new FormData()
      form.append('conversationId', conversation.id)
      form.append('file', new File([bytes], 'book.xlsx'))
      return app.request('/api/files', {
        method: 'POST',
        headers: { Cookie: cookie },
        body: form,
      })
    }

    const invalidResponse = await upload(Buffer.from('not an xlsx'))
    expect(invalidResponse.status).toBe(400)
    const validResponse = await upload(createXlsxFixture())
    expect(validResponse.status).toBe(200)
    await expect(validResponse.json()).resolves.toMatchObject({
      conversationId: conversation.id,
    })
  })

  it('restores an artifact after restart and enforces its owner', async () => {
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
    const createResponse = await app.request('/api/conversations', {
      method: 'POST',
      headers: { Cookie: aliceCookie },
    })
    const conversation = await createResponse.json() as { id: string }
    const form = new FormData()
    form.append('conversationId', conversation.id)
    form.append('file', new File([createXlsxFixture()], 'book.xlsx'))
    const uploadResponse = await app.request('/api/files', {
      method: 'POST',
      headers: { Cookie: aliceCookie },
      body: form,
    })
    const uploaded = await uploadResponse.json() as { fileId: string }
    const edit = commitWorkbookCellEdit(uploaded.fileId, 0, {
      sheetName: 'Data',
      cellAddress: 'A1',
      valueKind: 'text',
      value: 'persisted',
    })

    clearWorkbookStoreForTests()
    closePersistenceForTests()

    const aliceDownload = await app.request(edit.artifact.downloadUrl, {
      headers: { Cookie: aliceCookie },
    })
    expect(aliceDownload.status).toBe(200)
    expect((await aliceDownload.arrayBuffer()).byteLength).toBeGreaterThan(0)

    const deleteResponse = await app.request(
      `/api/conversations/${conversation.id}`,
      { method: 'DELETE', headers: { Cookie: aliceCookie } },
    )
    expect(deleteResponse.status).toBe(200)
    const deletedDownload = await app.request(edit.artifact.downloadUrl, {
      headers: { Cookie: aliceCookie },
    })
    expect(deletedDownload.status).toBe(404)

    const bobCookie = await register('bobby')
    const bobDownload = await app.request(edit.artifact.downloadUrl, {
      headers: { Cookie: bobCookie },
    })
    expect(bobDownload.status).toBe(404)
  })
})
