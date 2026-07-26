import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventSchemas, EventType, type RunAgentInput } from '@ag-ui/core'
import type { ProtocolEvent } from '@langchain/langgraph'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closePersistenceForTests } from '../db'
import { createApp } from '../index'

let dataDir = ''

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'data-agent-ag-ui-'))
  process.env.DATA_AGENT_DATA_DIR = dataDir
})

afterEach(() => {
  closePersistenceForTests()
  delete process.env.DATA_AGENT_DATA_DIR
  rmSync(dataDir, { recursive: true, force: true })
})

function createInput(threadId: string): RunAgentInput {
  return {
    threadId,
    runId: 'run-1',
    state: {},
    messages: [{ id: 'message-1', role: 'user', content: 'hello' }],
    tools: [],
    context: [],
    forwardedProps: { skills: [] },
  }
}

function protocolEvent(
  seq: number,
  data: unknown,
  method: ProtocolEvent['method'] = 'messages',
): ProtocolEvent {
  return {
    type: 'event',
    seq,
    method,
    params: { namespace: [], timestamp: seq, node: 'model', data },
  }
}

describe('AG-UI route', () => {
  it('authenticates, validates ownership, and streams AG-UI events', async () => {
    const received: string[] = []
    const app = createApp({
      agUiRunner: async function* (input) {
        received.push(input.messages[0]?.content ?? '')
        yield protocolEvent(1, { event: 'message-start', role: 'ai', id: 'answer-1' })
        yield protocolEvent(2, {
          event: 'content-block-start',
          index: 0,
          content: { type: 'text', text: '' },
        })
        yield protocolEvent(3, {
          event: 'content-block-delta',
          index: 0,
          delta: { type: 'text-delta', text: 'hel' },
        })
        yield protocolEvent(4, {
          event: 'content-block-delta',
          index: 0,
          delta: { type: 'text-delta', text: 'lo' },
        })
        yield protocolEvent(5, {
          event: 'content-block-finish',
          index: 0,
          content: { type: 'text', text: 'hello' },
        })
        yield protocolEvent(6, { event: 'message-finish' })
      },
    })

    const unauthenticated = await app.request('/api/ag-ui', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(createInput('missing')),
    })
    expect(unauthenticated.status).toBe(401)

    const register = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'password123' }),
    })
    const cookie = register.headers.get('set-cookie')?.split(';')[0] ?? ''
    const conversationResponse = await app.request('/api/conversations', {
      method: 'POST',
      headers: { Cookie: cookie },
    })
    const conversation = await conversationResponse.json() as { id: string }

    const invalid = await app.request('/api/ag-ui', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: '{}',
    })
    expect(invalid.status).toBe(400)

    const missing = await app.request('/api/ag-ui', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(createInput('missing')),
    })
    expect(missing.status).toBe(404)

    const response = await app.request('/api/ag-ui', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(createInput(conversation.id)),
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const events = (await response.text())
      .trim()
      .split('\n\n')
      .map((line) => EventSchemas.parse(JSON.parse(line.slice(6))))
    expect(events.map((event) => event.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_FINISHED,
    ])
    expect(received).toEqual(['hello'])
  })
})
