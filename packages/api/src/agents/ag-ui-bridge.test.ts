import { EventSchemas, EventType } from '@ag-ui/core'
import type { ProtocolEvent } from '@langchain/langgraph'
import { describe, expect, it } from 'vitest'
import { AgUiEventBridge } from './ag-ui-bridge'

function event(
  seq: number,
  method: ProtocolEvent['method'],
  data: unknown,
  namespace: string[] = [],
): ProtocolEvent {
  return {
    type: 'event',
    seq,
    method,
    params: { namespace, timestamp: seq, node: 'worker', data },
  }
}

describe('AgUiEventBridge', () => {
  it('maps every Deep Agents v3 event family to valid AG-UI events', () => {
    const bridge = new AgUiEventBridge({ threadId: 'thread-1', runId: 'run-1' })
    const source: ProtocolEvent[] = [
      event(1, 'lifecycle', { event: 'started' }),
      event(2, 'lifecycle', { event: 'started', graph_name: 'researcher' }, ['researcher']),
      event(3, 'messages', { event: 'message-start', role: 'ai', id: 'message-1' }),
      event(4, 'messages', {
        event: 'content-block-start',
        index: 0,
        content: {
          type: 'reasoning',
          reasoning: '',
          encrypted_content: 'encrypted-reasoning',
        },
      }),
      event(5, 'messages', {
        event: 'content-block-delta',
        index: 0,
        delta: { type: 'reasoning-delta', reasoning: 'think' },
      }),
      event(6, 'messages', {
        event: 'content-block-finish',
        index: 0,
        content: { type: 'reasoning', reasoning: 'thinking' },
      }),
      event(7, 'messages', {
        event: 'content-block-start',
        index: 1,
        content: { type: 'tool_call_chunk', id: 'tool-1', name: 'search', args: '' },
      }),
      event(8, 'messages', {
        event: 'content-block-delta',
        index: 1,
        delta: { type: 'block-delta', fields: { type: 'tool_call_chunk', args: '{"q":"x"}' } },
      }),
      event(9, 'messages', {
        event: 'content-block-finish',
        index: 1,
        content: { type: 'tool_call', id: 'tool-1', name: 'search', args: { q: 'x' } },
      }),
      event(10, 'messages', {
        event: 'content-block-start',
        index: 2,
        content: { type: 'text', text: '' },
      }),
      event(11, 'messages', {
        event: 'content-block-delta',
        index: 2,
        delta: { type: 'text-delta', text: 'done' },
      }),
      event(12, 'messages', {
        event: 'content-block-finish',
        index: 2,
        content: { type: 'text', text: 'done' },
      }),
      event(13, 'messages', { event: 'message-finish' }),
      event(14, 'tools', { event: 'tool-started', tool_call_id: 'tool-1', tool_name: 'search', input: { q: 'x' } }),
      event(15, 'tools', { event: 'tool-output-delta', tool_call_id: 'tool-1', delta: 'partial' }),
      event(16, 'tools', { event: 'tool-finished', tool_call_id: 'tool-1', output: { ok: true } }),
      event(17, 'values', {
        answer: 1,
        messages: [{ id: 'message-1', role: 'assistant', content: 'done' }],
      }),
      event(18, 'updates', { node: 'worker', values: { 'a/b': 2 } }),
      event(19, 'tasks', { id: 'task-1', type: 'research', status: 'running' }),
      event(20, 'tasks', { id: 'task-1', type: 'research', patch: [{ op: 'add', path: '/status', value: 'done' }] }),
      event(21, 'custom', { name: 'progress', payload: { percent: 50 } }),
      event(22, 'custom', {
        payload: { type: EventType.TEXT_MESSAGE_CHUNK, messageId: 'message-2', delta: 'chunk' },
      }),
      event(23, 'checkpoints', { id: 'checkpoint-1', step: 1, source: 'loop' }),
      event(24, 'debug-channel', { debug: true }),
      event(25, 'input.requested', {
        interrupt_id: 'interrupt-1',
        payload: { reason: 'approval', message: 'Continue?' },
      }),
      event(26, 'lifecycle', { event: 'completed' }, ['researcher']),
      event(27, 'lifecycle', { event: 'interrupted' }),
    ]

    const mapped = source.flatMap((item) => bridge.translate(item))
    mapped.push(...bridge.finish())
    for (const item of mapped) expect(EventSchemas.safeParse(item).success).toBe(true)

    const types = new Set(mapped.map((item) => item.type))
    expect([...types]).toEqual(expect.arrayContaining([
      EventType.STEP_STARTED,
      EventType.STEP_FINISHED,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.REASONING_START,
      EventType.REASONING_MESSAGE_START,
      EventType.REASONING_MESSAGE_CONTENT,
      EventType.REASONING_MESSAGE_END,
      EventType.REASONING_END,
      EventType.REASONING_ENCRYPTED_VALUE,
      EventType.TOOL_CALL_START,
      EventType.TOOL_CALL_ARGS,
      EventType.TOOL_CALL_END,
      EventType.TOOL_CALL_RESULT,
      EventType.STATE_SNAPSHOT,
      EventType.STATE_DELTA,
      EventType.MESSAGES_SNAPSHOT,
      EventType.ACTIVITY_SNAPSHOT,
      EventType.ACTIVITY_DELTA,
      EventType.CUSTOM,
      EventType.RAW,
      EventType.TEXT_MESSAGE_CHUNK,
      EventType.RUN_FINISHED,
    ]))
    expect(mapped.at(-1)).toMatchObject({
      type: EventType.RUN_FINISHED,
      outcome: {
        type: 'interrupt',
        interrupts: [{ id: 'interrupt-1', reason: 'approval', message: 'Continue?' }],
      },
    })
  })

  it('closes open events before a run error', () => {
    const bridge = new AgUiEventBridge({ threadId: 'thread-1', runId: 'run-1' })
    bridge.translate(event(1, 'messages', {
      event: 'message-start',
      role: 'ai',
      id: 'message-1',
    }))
    bridge.translate(event(2, 'messages', {
      event: 'content-block-start',
      index: 0,
      content: { type: 'text', text: 'partial' },
    }))

    expect(bridge.finish({ message: 'boom', code: 'MODEL_ERROR' }).map((item) => item.type)).toEqual([
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_ERROR,
    ])
  })

  it('keeps concurrent lifecycle steps distinct by namespace', () => {
    const bridge = new AgUiEventBridge({ threadId: 'thread-1', runId: 'run-1' })
    const mapped = [
      event(1, 'lifecycle', { event: 'started', graph_name: 'model_request' }, ['model_request:first']),
      event(2, 'lifecycle', { event: 'started', graph_name: 'model_request' }, ['model_request:second']),
      event(3, 'lifecycle', { event: 'completed', graph_name: 'model_request' }, ['model_request:first']),
      event(4, 'lifecycle', { event: 'completed', graph_name: 'model_request' }, ['model_request:second']),
    ].flatMap((item) => bridge.translate(item))

    expect(mapped.map((item) => ({ type: item.type, stepName: 'stepName' in item ? item.stepName : undefined }))).toEqual([
      { type: EventType.STEP_STARTED, stepName: 'model_request:first' },
      { type: EventType.STEP_STARTED, stepName: 'model_request:second' },
      { type: EventType.STEP_FINISHED, stepName: 'model_request:first' },
      { type: EventType.STEP_FINISHED, stepName: 'model_request:second' },
    ])
  })
})
