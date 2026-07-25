import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AIMessage } from '@langchain/core/messages'
import { END, MessagesAnnotation, START, StateGraph } from '@langchain/langgraph'
import { closePersistenceForTests, getPersistence } from '../db'
import { createApp } from '../index'

let dataDir = ''

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'data-agent-chat-memory-'))
  process.env.DATA_AGENT_DATA_DIR = dataDir
})

afterEach(() => {
  closePersistenceForTests()
  delete process.env.DATA_AGENT_DATA_DIR
  rmSync(dataDir, { recursive: true, force: true })
})

async function registerAndCreateConversation(
  app: ReturnType<typeof createApp>,
): Promise<{ cookie: string; conversationId: string }> {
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
  return { cookie, conversationId: conversation.id }
}

describe('stream conversation memory', () => {
  it('passes only the newest user message with the owned conversation id', async () => {
    const inputs: unknown[] = []
    const app = createApp({
      generalAgentStreamRunner: async function* (input) {
        inputs.push(input)
        yield 'remembered response'
      },
    })
    const { cookie, conversationId } = await registerAndCreateConversation(app)

    const response = await app.request('/api/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        conversationId,
        messages: [
          { role: 'user', content: 'old question' },
          { role: 'assistant', content: 'old answer' },
          { role: 'user', content: 'new question' },
          { role: 'assistant', content: 'client-side placeholder' },
        ],
      }),
    })
    expect(response.status).toBe(200)
    await response.text()
    expect(inputs).toMatchObject([{
      conversationId,
      messages: [{ role: 'user', content: 'new question' }],
    }])
  })

  it('returns 409 while the same conversation is already running', async () => {
    let entered!: () => void
    let release!: () => void
    const started = new Promise<void>((resolve) => { entered = resolve })
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const app = createApp({
      generalAgentStreamRunner: async function* () {
        entered()
        await blocked
        yield 'done'
      },
    })
    const { cookie, conversationId } = await registerAndCreateConversation(app)
    const request = () => app.request('/api/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        conversationId,
        messages: [{ role: 'user', content: 'hello' }],
      }),
    })

    const firstResponse = await request()
    const firstBody = firstResponse.text()
    await started
    const conflictingResponse = await request()
    expect(conflictingResponse.status).toBe(409)
    release()
    await firstBody
  })

  it('restores serialized LangChain messages through the conversation API', async () => {
    const graph = new StateGraph(MessagesAnnotation)
      .addNode('reply', () => ({
        messages: [new AIMessage('remembered response')],
      }))
      .addEdge(START, 'reply')
      .addEdge('reply', END)
      .compile({ checkpointer: getPersistence().checkpointer })
    const app = createApp({
      generalAgentStreamRunner: async function* (input) {
        await graph.invoke(
          { messages: input.messages },
          { configurable: { thread_id: input.conversationId } },
        )
        yield 'remembered response'
      },
    })
    const { cookie, conversationId } = await registerAndCreateConversation(app)

    const streamResponse = await app.request('/api/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        conversationId,
        messages: [{ role: 'user', content: 'remember this' }],
      }),
    })
    await streamResponse.text()
    closePersistenceForTests()

    const detailResponse = await app.request(
      `/api/conversations/${conversationId}`,
      { headers: { Cookie: cookie } },
    )
    expect(detailResponse.status).toBe(200)
    await expect(detailResponse.json()).resolves.toMatchObject({
      messages: [
        { role: 'user', content: 'remember this' },
        { role: 'assistant', content: 'remembered response' },
      ],
    })
  })
})
