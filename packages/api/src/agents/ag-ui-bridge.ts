import { randomUUID } from 'node:crypto'
import {
  EventSchemas,
  EventType,
  MessageSchema,
  type AGUIEvent,
  type Message,
} from '@ag-ui/core'
import type { ProtocolEvent } from '@langchain/langgraph'

type JsonRecord = Record<string, unknown>

type MessageState = {
  id: string
  role: 'assistant' | 'user' | 'system'
  textOpen: boolean
  reasoningOpen: boolean
  blocks: Map<number, {
    type: string
    toolCallId?: string
    text: string
    reasoning: string
  }>
}

type ToolState = {
  started: boolean
  ended: boolean
  args: string
}

type InterruptState = {
  id: string
  reason: string
  message?: string
  toolCallId?: string
  responseSchema?: Record<string, unknown>
  expiresAt?: string
  metadata?: Record<string, unknown>
}

export type AgUiBridgeRun = {
  threadId: string
  runId: string
  parentRunId?: string
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringValue(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

function optionalString(record: JsonRecord, key: string): string | undefined {
  return typeof record[key] === 'string' ? record[key] : undefined
}

function messageKey(event: ProtocolEvent): string {
  return `${event.params.namespace.join('/')}:${event.params.node ?? ''}`
}

function pointerSegment(value: string): string {
  return value.replaceAll('~', '~0').replaceAll('/', '~1')
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return stringValue(content)
  return content
    .map((part) =>
      isRecord(part) && part.type === 'text' && typeof part.text === 'string'
        ? part.text
        : '',
    )
    .join('')
}

function toAgUiMessage(value: unknown, index: number): Message | undefined {
  const parsed = MessageSchema.safeParse(value)
  if (parsed.success) return parsed.data
  if (!isRecord(value)) return undefined

  const rawRole = optionalString(value, 'role') ?? optionalString(value, 'type')
  const role = rawRole === 'ai' ? 'assistant' : rawRole === 'human' ? 'user' : rawRole
  const id = optionalString(value, 'id') ?? `state-message-${index}`
  const content = contentText(value.content)
  let candidate: unknown

  if (role === 'assistant') {
    const rawToolCalls = Array.isArray(value.tool_calls) ? value.tool_calls : []
    candidate = {
      id,
      role,
      content,
      toolCalls: rawToolCalls.flatMap((toolCall) => {
        if (!isRecord(toolCall)) return []
        const toolId = optionalString(toolCall, 'id')
        const name = optionalString(toolCall, 'name')
        if (!toolId || !name) return []
        return [{
          id: toolId,
          type: 'function',
          function: { name, arguments: stringValue(toolCall.args ?? {}) },
        }]
      }),
    }
  } else if (role === 'tool') {
    candidate = {
      id,
      role,
      content,
      toolCallId:
        optionalString(value, 'toolCallId') ??
        optionalString(value, 'tool_call_id') ??
        id,
    }
  } else if (role === 'user' || role === 'system') {
    candidate = { id, role, content }
  } else {
    return undefined
  }

  const normalized = MessageSchema.safeParse(candidate)
  return normalized.success ? normalized.data : undefined
}

function encryptedValue(record: JsonRecord): string | undefined {
  return (
    optionalString(record, 'encrypted_content') ??
    optionalString(record, 'encryptedValue') ??
    optionalString(record, 'signature')
  )
}

export class AgUiEventBridge {
  private readonly messages = new Map<string, MessageState>()
  private readonly tools = new Map<string, ToolState>()
  private readonly interrupts = new Map<string, InterruptState>()
  private readonly openSteps = new Set<string>()
  private readonly encrypted = new Set<string>()
  private terminal: 'success' | 'failed' | 'interrupted' = 'success'
  private terminalError = 'Agent 调用失败'
  private finished = false

  constructor(private readonly run: AgUiBridgeRun) {}

  translate(event: ProtocolEvent): AGUIEvent[] {
    if (this.finished) return []
    let events: AGUIEvent[]
    switch (event.method) {
      case 'lifecycle':
        events = this.lifecycle(event)
        break
      case 'messages':
        events = this.message(event)
        break
      case 'tools':
        events = this.tool(event)
        break
      case 'input.requested':
      case 'input':
        events = this.input(event)
        break
      case 'values':
        events = this.values(event)
        break
      case 'updates':
        events = this.updates(event)
        break
      case 'tasks':
        events = this.tasks(event)
        break
      case 'custom':
        events = this.custom(event)
        break
      case 'checkpoints':
        events = [{
          type: EventType.RAW,
          source: 'langgraph.checkpoints',
          event,
          timestamp: event.params.timestamp,
        }]
        break
      default:
        events = [{
          type: EventType.RAW,
          source: `langgraph.${event.method}`,
          event,
          timestamp: event.params.timestamp,
        }]
    }
    return events.map((item) => EventSchemas.parse(item))
  }

  finish(error?: { message: string; code?: string }): AGUIEvent[] {
    if (this.finished) return []
    this.finished = true
    const events: AGUIEvent[] = []
    for (const state of this.messages.values()) events.push(...this.closeMessage(state))
    for (const stepName of this.openSteps) {
      events.push({ type: EventType.STEP_FINISHED, stepName })
    }
    this.openSteps.clear()

    if (error || this.terminal === 'failed') {
      events.push({
        type: EventType.RUN_ERROR,
        message: error?.message ?? this.terminalError,
        ...(error?.code ? { code: error.code } : {}),
      })
    } else {
      events.push({
        type: EventType.RUN_FINISHED,
        threadId: this.run.threadId,
        runId: this.run.runId,
        outcome:
          this.terminal === 'interrupted'
            ? { type: 'interrupt', interrupts: [...this.interrupts.values()] }
            : { type: 'success' },
      })
    }
    return events.map((item) => EventSchemas.parse(item))
  }

  private lifecycle(event: ProtocolEvent): AGUIEvent[] {
    if (!isRecord(event.params.data)) return this.raw(event)
    const status = optionalString(event.params.data, 'event')
    const root = event.params.namespace.length === 0
    if (root) {
      if (status === 'failed') {
        this.terminal = 'failed'
        this.terminalError = optionalString(event.params.data, 'error') ?? this.terminalError
      } else if (status === 'interrupted') {
        this.terminal = 'interrupted'
      }
      return status === 'running'
        ? [{
            type: EventType.CUSTOM,
            name: 'langgraph.lifecycle.running',
            value: event.params.data,
            timestamp: event.params.timestamp,
          }]
        : []
    }

    const stepName =
      optionalString(event.params.data, 'graph_name') ??
      event.params.namespace.join('/')
    if (status === 'started') {
      this.openSteps.add(stepName)
      return [{ type: EventType.STEP_STARTED, stepName, timestamp: event.params.timestamp }]
    }
    if (status === 'completed' || status === 'failed' || status === 'interrupted') {
      this.openSteps.delete(stepName)
      return [{ type: EventType.STEP_FINISHED, stepName, timestamp: event.params.timestamp }]
    }
    return this.raw(event)
  }

  private message(event: ProtocolEvent): AGUIEvent[] {
    if (!isRecord(event.params.data)) return this.raw(event)
    const data = event.params.data
    const kind = optionalString(data, 'event')
    const key = messageKey(event)
    if (kind === 'message-start') {
      const previous = this.messages.get(key)
      const events = previous ? this.closeMessage(previous) : []
      const rawRole = optionalString(data, 'role')
      this.messages.set(key, {
        id: optionalString(data, 'id') ?? randomUUID(),
        role: rawRole === 'human' ? 'user' : rawRole === 'system' ? 'system' : 'assistant',
        textOpen: false,
        reasoningOpen: false,
        blocks: new Map(),
      })
      return events
    }

    const state = this.messages.get(key)
    if (!state) return this.raw(event)
    if (kind === 'content-block-start') return this.blockStart(state, data, event)
    if (kind === 'content-block-delta') return this.blockDelta(state, data, event)
    if (kind === 'content-block-finish') return this.blockFinish(state, data, event)
    if (kind === 'message-finish') {
      this.messages.delete(key)
      return this.closeMessage(state)
    }
    if (kind === 'error') {
      this.messages.delete(key)
      this.terminal = 'failed'
      this.terminalError = optionalString(data, 'message') ?? this.terminalError
      return this.closeMessage(state)
    }
    return this.raw(event)
  }

  private blockStart(
    state: MessageState,
    data: JsonRecord,
    event: ProtocolEvent,
  ): AGUIEvent[] {
    if (!isRecord(data.content) || typeof data.index !== 'number') return this.raw(event)
    const content = data.content
    const type = optionalString(content, 'type') ?? 'unknown'
    const block = { type, text: '', reasoning: '', toolCallId: undefined as string | undefined }
    state.blocks.set(data.index, block)
    if (type === 'text') {
      const events = this.ensureText(state, event.params.timestamp)
      const text = optionalString(content, 'text') ?? ''
      block.text = text
      if (text) events.push(...this.textDelta(state, text, event.params.timestamp))
      return events
    }
    if (type === 'reasoning') {
      const events = this.ensureReasoning(state, event.params.timestamp)
      const reasoning = optionalString(content, 'reasoning') ?? ''
      block.reasoning = reasoning
      if (reasoning) events.push(...this.reasoningDelta(state, reasoning, event.params.timestamp))
      events.push(...this.encryptedEvents('message', state.id, content, event.params.timestamp))
      return events
    }
    if (type === 'tool_call' || type === 'tool_call_chunk' || type === 'server_tool_call' || type === 'server_tool_call_chunk' || type === 'invalid_tool_call') {
      const toolCallId = optionalString(content, 'id') ?? `${state.id}:tool:${data.index}`
      block.toolCallId = toolCallId
      const events = this.ensureTool(
        toolCallId,
        optionalString(content, 'name') ?? 'tool',
        state.id,
        event.params.timestamp,
      )
      if (content.args !== undefined && content.args !== null) {
        events.push(...this.toolArgs(toolCallId, stringValue(content.args), event.params.timestamp))
      }
      events.push(...this.encryptedEvents('tool-call', toolCallId, content, event.params.timestamp))
      return events
    }
    if (type === 'server_tool_result') return this.toolResult(content, event)
    return this.raw(event)
  }

  private blockDelta(
    state: MessageState,
    data: JsonRecord,
    event: ProtocolEvent,
  ): AGUIEvent[] {
    if (!isRecord(data.delta)) return this.raw(event)
    const delta = data.delta
    const type = optionalString(delta, 'type')
    const block = typeof data.index === 'number' ? state.blocks.get(data.index) : undefined
    if (type === 'text-delta') {
      const text = optionalString(delta, 'text') ?? ''
      if (block) block.text += text
      return this.textDelta(state, text, event.params.timestamp)
    }
    if (type === 'reasoning-delta') {
      const reasoning = optionalString(delta, 'reasoning') ?? ''
      if (block) block.reasoning += reasoning
      return this.reasoningDelta(
        state,
        reasoning,
        event.params.timestamp,
      )
    }
    if (type === 'block-delta' && isRecord(delta.fields)) {
      const fields = delta.fields
      const toolCallId = block?.toolCallId
      const events: AGUIEvent[] = []
      if (toolCallId && fields.args !== undefined) {
        const args = stringValue(fields.args)
        const current = this.tools.get(toolCallId)?.args ?? ''
        events.push(...this.toolArgs(
          toolCallId,
          args.startsWith(current) ? args.slice(current.length) : args,
          event.params.timestamp,
        ))
      }
      if (state.reasoningOpen && fields.reasoning !== undefined) {
        const reasoning = stringValue(fields.reasoning)
        const current = block?.reasoning ?? ''
        if (block) block.reasoning = reasoning
        events.push(...this.reasoningDelta(
          state,
          reasoning.startsWith(current) ? reasoning.slice(current.length) : reasoning,
          event.params.timestamp,
        ))
      }
      events.push(...this.encryptedEvents(
        toolCallId ? 'tool-call' : 'message',
        toolCallId ?? state.id,
        fields,
        event.params.timestamp,
      ))
      return events.length ? events : this.raw(event)
    }
    return this.raw(event)
  }

  private blockFinish(
    state: MessageState,
    data: JsonRecord,
    event: ProtocolEvent,
  ): AGUIEvent[] {
    if (!isRecord(data.content)) return this.raw(event)
    const content = data.content
    const index = typeof data.index === 'number' ? data.index : -1
    const block = state.blocks.get(index)
    const type = optionalString(content, 'type') ?? block?.type
    if (type === 'text') {
      const finalText = optionalString(content, 'text') ?? ''
      const events = finalText.startsWith(block?.text ?? '')
        ? this.textDelta(state, finalText.slice(block?.text.length ?? 0), event.params.timestamp)
        : []
      state.blocks.delete(index)
      return events
    }
    if (type === 'reasoning') {
      const finalText = optionalString(content, 'reasoning') ?? ''
      const events = finalText.startsWith(block?.reasoning ?? '')
        ? this.reasoningDelta(
            state,
            finalText.slice(block?.reasoning.length ?? 0),
            event.params.timestamp,
          )
        : []
      events.push(...this.encryptedEvents('message', state.id, content, event.params.timestamp))
      state.blocks.delete(index)
      if (![...state.blocks.values()].some((item) => item.type === 'reasoning')) {
        events.push(...this.closeReasoning(state))
      }
      return events
    }
    if (type === 'server_tool_result') {
      state.blocks.delete(index)
      return this.toolResult(content, event)
    }
    const toolCallId = optionalString(content, 'id') ?? block?.toolCallId
    if (toolCallId) {
      const events: AGUIEvent[] = []
      if (content.args !== undefined && content.args !== null) {
        const args = stringValue(content.args)
        const current = this.tools.get(toolCallId)?.args ?? ''
        if (args.startsWith(current)) {
          events.push(...this.toolArgs(toolCallId, args.slice(current.length), event.params.timestamp))
        }
      }
      events.push(...this.encryptedEvents('tool-call', toolCallId, content, event.params.timestamp))
      events.push(...this.endTool(toolCallId, event.params.timestamp))
      state.blocks.delete(index)
      return events
    }
    return this.raw(event)
  }

  private tool(event: ProtocolEvent): AGUIEvent[] {
    if (!isRecord(event.params.data)) return this.raw(event)
    const data = event.params.data
    const kind = optionalString(data, 'event')
    const id = optionalString(data, 'tool_call_id')
    if (!id) return this.raw(event)
    if (kind === 'tool-output-delta') {
      return [{
        type: EventType.CUSTOM,
        name: 'langgraph.tool.output.delta',
        value: { toolCallId: id, delta: optionalString(data, 'delta') ?? '' },
        timestamp: event.params.timestamp,
      }]
    }

    const events = this.ensureTool(
      id,
      optionalString(data, 'tool_name') ?? 'tool',
      undefined,
      event.params.timestamp,
    )
    if (kind === 'tool-started') {
      if (data.input !== undefined) {
        events.push(...this.toolArgs(id, stringValue(data.input), event.params.timestamp))
      }
      events.push(...this.endTool(id, event.params.timestamp))
      return events
    }
    events.push(...this.endTool(id, event.params.timestamp))
    if (kind === 'tool-finished' || kind === 'tool-error') {
      events.push({
        type: EventType.TOOL_CALL_RESULT,
        messageId: randomUUID(),
        toolCallId: id,
        content:
          kind === 'tool-error'
            ? optionalString(data, 'message') ?? 'Tool execution failed'
            : stringValue(data.output),
        role: 'tool',
        timestamp: event.params.timestamp,
      })
      return events
    }
    return this.raw(event)
  }

  private input(event: ProtocolEvent): AGUIEvent[] {
    if (!isRecord(event.params.data)) return this.raw(event)
    const data = event.params.data
    const id = optionalString(data, 'interrupt_id') ?? randomUUID()
    const payload = isRecord(data.payload) ? data.payload : {}
    this.interrupts.set(id, {
      id,
      reason: optionalString(payload, 'reason') ?? 'Agent 请求用户输入',
      ...(optionalString(payload, 'message') ? { message: optionalString(payload, 'message') } : {}),
      ...(optionalString(payload, 'toolCallId') ? { toolCallId: optionalString(payload, 'toolCallId') } : {}),
      ...(isRecord(payload.responseSchema) ? { responseSchema: payload.responseSchema } : {}),
      ...(optionalString(payload, 'expiresAt') ? { expiresAt: optionalString(payload, 'expiresAt') } : {}),
      ...(isRecord(payload.metadata) ? { metadata: payload.metadata } : {}),
    })
    return [{
      type: EventType.CUSTOM,
      name: 'langgraph.input.requested',
      value: { interruptId: id, payload: data.payload, namespace: event.params.namespace },
      timestamp: event.params.timestamp,
    }]
  }

  private values(event: ProtocolEvent): AGUIEvent[] {
    const events: AGUIEvent[] = [{
      type: EventType.STATE_SNAPSHOT,
      snapshot: event.params.data,
      timestamp: event.params.timestamp,
    }]
    if (isRecord(event.params.data) && Array.isArray(event.params.data.messages)) {
      const messages = event.params.data.messages.flatMap((value, index) => {
        const message = toAgUiMessage(value, index)
        return message ? [message] : []
      })
      events.push({
        type: EventType.MESSAGES_SNAPSHOT,
        messages,
        timestamp: event.params.timestamp,
      })
    }
    return events
  }

  private updates(event: ProtocolEvent): AGUIEvent[] {
    if (!isRecord(event.params.data) || !isRecord(event.params.data.values)) return this.raw(event)
    const values = event.params.data.values
    const stepName = optionalString(event.params.data, 'node') ?? event.params.node
    const delta = Object.entries(values).map(([key, value]) => ({
      op: 'add',
      path: `/${pointerSegment(key)}`,
      value,
    }))
    return [
      ...(stepName ? [{ type: EventType.STEP_STARTED, stepName } as AGUIEvent] : []),
      { type: EventType.STATE_DELTA, delta, timestamp: event.params.timestamp },
      ...(stepName ? [{ type: EventType.STEP_FINISHED, stepName } as AGUIEvent] : []),
    ]
  }

  private tasks(event: ProtocolEvent): AGUIEvent[] {
    const data = isRecord(event.params.data)
      ? event.params.data
      : { value: event.params.data }
    const messageId =
      optionalString(data, 'id') ??
      optionalString(data, 'task_id') ??
      `task-${event.seq}`
    const activityType =
      optionalString(data, 'activityType') ??
      optionalString(data, 'type') ??
      optionalString(data, 'name') ??
      'langgraph.task'
    if (Array.isArray(data.patch)) {
      return [{
        type: EventType.ACTIVITY_DELTA,
        messageId,
        activityType,
        patch: data.patch,
        timestamp: event.params.timestamp,
      }]
    }
    return [{
      type: EventType.ACTIVITY_SNAPSHOT,
      messageId,
      activityType,
      content: data,
      replace: true,
      timestamp: event.params.timestamp,
    }]
  }

  private custom(event: ProtocolEvent): AGUIEvent[] {
    if (!isRecord(event.params.data)) return this.raw(event)
    const payload = event.params.data.payload
    const forwarded = EventSchemas.safeParse(payload)
    if (forwarded.success) return [forwarded.data]
    return [{
      type: EventType.CUSTOM,
      name: optionalString(event.params.data, 'name') ?? 'langgraph.custom',
      value: payload,
      timestamp: event.params.timestamp,
    }]
  }

  private ensureText(state: MessageState, timestamp?: number): AGUIEvent[] {
    if (state.textOpen) return []
    state.textOpen = true
    return [{
      type: EventType.TEXT_MESSAGE_START,
      messageId: state.id,
      role: state.role,
      timestamp,
    }]
  }

  private textDelta(state: MessageState, delta: string, timestamp?: number): AGUIEvent[] {
    const events = this.ensureText(state, timestamp)
    if (!delta) return events
    events.push({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: state.id, delta, timestamp })
    return events
  }

  private ensureReasoning(state: MessageState, timestamp?: number): AGUIEvent[] {
    if (state.reasoningOpen) return []
    state.reasoningOpen = true
    return [
      { type: EventType.REASONING_START, messageId: state.id, timestamp },
      {
        type: EventType.REASONING_MESSAGE_START,
        messageId: state.id,
        role: 'reasoning',
        timestamp,
      },
    ]
  }

  private reasoningDelta(state: MessageState, delta: string, timestamp?: number): AGUIEvent[] {
    const events = this.ensureReasoning(state, timestamp)
    if (!delta) return events
    events.push({
      type: EventType.REASONING_MESSAGE_CONTENT,
      messageId: state.id,
      delta,
      timestamp,
    })
    return events
  }

  private closeReasoning(state: MessageState): AGUIEvent[] {
    if (!state.reasoningOpen) return []
    state.reasoningOpen = false
    return [
      { type: EventType.REASONING_MESSAGE_END, messageId: state.id },
      { type: EventType.REASONING_END, messageId: state.id },
    ]
  }

  private closeMessage(state: MessageState): AGUIEvent[] {
    const events = this.closeReasoning(state)
    for (const block of state.blocks.values()) {
      if (block.toolCallId) events.push(...this.endTool(block.toolCallId))
    }
    state.blocks.clear()
    if (state.textOpen) {
      state.textOpen = false
      events.push({ type: EventType.TEXT_MESSAGE_END, messageId: state.id })
    }
    return events
  }

  private ensureTool(
    toolCallId: string,
    toolCallName: string,
    parentMessageId?: string,
    timestamp?: number,
  ): AGUIEvent[] {
    const state = this.tools.get(toolCallId) ?? { started: false, ended: false, args: '' }
    this.tools.set(toolCallId, state)
    if (state.started) return []
    state.started = true
    return [{
      type: EventType.TOOL_CALL_START,
      toolCallId,
      toolCallName,
      ...(parentMessageId ? { parentMessageId } : {}),
      timestamp,
    }]
  }

  private toolArgs(toolCallId: string, delta: string, timestamp?: number): AGUIEvent[] {
    const state = this.tools.get(toolCallId)
    if (!state || !delta || state.ended) return []
    state.args += delta
    return [{ type: EventType.TOOL_CALL_ARGS, toolCallId, delta, timestamp }]
  }

  private endTool(toolCallId: string, timestamp?: number): AGUIEvent[] {
    const state = this.tools.get(toolCallId)
    if (!state || state.ended) return []
    state.ended = true
    return [{ type: EventType.TOOL_CALL_END, toolCallId, timestamp }]
  }

  private toolResult(content: JsonRecord, event: ProtocolEvent): AGUIEvent[] {
    const id = optionalString(content, 'tool_call_id')
    if (!id) return this.raw(event)
    const events = this.ensureTool(id, 'tool', undefined, event.params.timestamp)
    events.push(...this.endTool(id, event.params.timestamp))
    events.push({
      type: EventType.TOOL_CALL_RESULT,
      messageId: optionalString(content, 'id') ?? randomUUID(),
      toolCallId: id,
      content: stringValue(content.output),
      role: 'tool',
      timestamp: event.params.timestamp,
    })
    return events
  }

  private encryptedEvents(
    subtype: 'message' | 'tool-call',
    entityId: string,
    content: JsonRecord,
    timestamp?: number,
  ): AGUIEvent[] {
    const value = encryptedValue(content)
    const key = `${subtype}:${entityId}:${value}`
    if (!value || this.encrypted.has(key)) return []
    this.encrypted.add(key)
    return [{
      type: EventType.REASONING_ENCRYPTED_VALUE,
      subtype,
      entityId,
      encryptedValue: value,
      timestamp,
    }]
  }

  private raw(event: ProtocolEvent): AGUIEvent[] {
    return [{
      type: EventType.RAW,
      source: `langgraph.${event.method}`,
      event,
      timestamp: event.params.timestamp,
    }]
  }
}
