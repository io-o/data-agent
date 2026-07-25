import { randomUUID } from 'node:crypto'
import {
  EventSchemas,
  EventType,
  RunAgentInputSchema,
  type AGUIEvent,
} from '@ag-ui/core'
import { EventEncoder } from '@ag-ui/encoder'
import { selectedAgentSkillsSchema } from '@data-agent/shared'
import { Hono } from 'hono'
import { streamSSE, type SSEStreamingApi } from 'hono/streaming'
import { z } from 'zod'
import type { GeneralAgentStreamRunner } from '../agents/general-agent'
import { streamGeneralAgent } from '../agents/general-agent'
import type { AuthEnv } from '../auth-context'
import { getAuthenticatedUser } from '../auth-context'
import {
  acquireConversationRun,
  getConversation,
  releaseConversationRun,
  touchConversation,
} from '../services/conversations'
import {
  resolveAgentSkills,
  UnknownAgentSkillsError,
} from '../services/skill-registry'

const forwardedPropsSchema = z
  .object({ skills: selectedAgentSkillsSchema })
  .strict()

export type AgUiRoutesDependencies = {
  agUiRunner?: GeneralAgentStreamRunner
}

function getNewestUserMessage(messages: unknown[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message || typeof message !== 'object' || !('role' in message)) continue
    if (message.role !== 'user' || !('content' in message)) continue
    return typeof message.content === 'string' && message.content.trim()
      ? message.content.trim()
      : undefined
  }
  return undefined
}

async function emit(
  sse: SSEStreamingApi,
  encoder: EventEncoder,
  event: AGUIEvent,
): Promise<void> {
  await sse.write(encoder.encodeSSE(EventSchemas.parse(event)))
}

function publicError(error: unknown): string {
  return error instanceof Error && error.message.trim()
    ? error.message
    : 'Agent 调用失败'
}

export function createAgUiRoutes(
  dependencies: AgUiRoutesDependencies = {},
): Hono<AuthEnv> {
  const app = new Hono<AuthEnv>()
  const runAgent = dependencies.agUiRunner ?? streamGeneralAgent

  app.post('/', async (c) => {
    const parsed = RunAgentInputSchema.safeParse(
      await c.req.json<unknown>().catch(() => undefined),
    )
    if (!parsed.success) return c.json({ error: 'AG-UI 请求格式错误' }, 400)

    const input = parsed.data
    const forwardedProps = forwardedPropsSchema.safeParse(input.forwardedProps)
    if (!forwardedProps.success) {
      return c.json({ error: 'AG-UI forwardedProps 格式错误' }, 400)
    }
    if (input.tools.length || input.context.length || input.resume?.length) {
      return c.json({ error: '当前 AG-UI 端点不支持客户端工具、上下文或恢复' }, 400)
    }
    const message = getNewestUserMessage(input.messages)
    if (!message) return c.json({ error: '请提供文本用户消息' }, 400)

    const user = getAuthenticatedUser(c)
    if (!getConversation(user.id, input.threadId)) {
      return c.json({ error: '未找到该对话' }, 404)
    }

    let skills
    try {
      skills = await resolveAgentSkills(forwardedProps.data.skills)
    } catch (error) {
      return c.json(
        { error: publicError(error) },
        error instanceof UnknownAgentSkillsError ? 400 : 500,
      )
    }
    if (!acquireConversationRun(input.threadId)) {
      return c.json({ error: '该对话正在生成回复' }, 409)
    }
    touchConversation(user.id, input.threadId, message)

    const requestSignal = c.req.raw.signal
    return streamSSE(c, async (sse) => {
      const encoder = new EventEncoder()
      const controller = new AbortController()
      const abort = (): void => controller.abort()
      let messageStarted = false
      const messageId = randomUUID()
      requestSignal.addEventListener('abort', abort, { once: true })
      sse.onAbort(abort)

      try {
        await emit(sse, encoder, {
          type: EventType.RUN_STARTED,
          threadId: input.threadId,
          runId: input.runId,
          parentRunId: input.parentRunId,
        })

        for await (const delta of runAgent({
          messages: [{ role: 'user', content: message }],
          conversationId: input.threadId,
          skills,
          signal: controller.signal,
        })) {
          if (controller.signal.aborted) return
          if (!delta) continue
          if (!messageStarted) {
            await emit(sse, encoder, {
              type: EventType.TEXT_MESSAGE_START,
              messageId,
              role: 'assistant',
            })
            messageStarted = true
          }
          await emit(sse, encoder, {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId,
            delta,
          })
        }

        if (!messageStarted) {
          await emit(sse, encoder, {
            type: EventType.TEXT_MESSAGE_START,
            messageId,
            role: 'assistant',
          })
          await emit(sse, encoder, {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId,
            delta: 'Agent 没有返回可展示的文本。',
          })
          messageStarted = true
        }
        await emit(sse, encoder, {
          type: EventType.TEXT_MESSAGE_END,
          messageId,
        })
        await emit(sse, encoder, {
          type: EventType.RUN_FINISHED,
          threadId: input.threadId,
          runId: input.runId,
          outcome: { type: 'success' },
        })
      } catch (error) {
        if (controller.signal.aborted) return
        if (messageStarted) {
          await emit(sse, encoder, {
            type: EventType.TEXT_MESSAGE_END,
            messageId,
          })
        }
        await emit(sse, encoder, {
          type: EventType.RUN_ERROR,
          message: publicError(error),
        })
      } finally {
        requestSignal.removeEventListener('abort', abort)
        releaseConversationRun(input.threadId)
      }
    })
  })

  return app
}
