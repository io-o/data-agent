import { Hono } from 'hono'
import {
  conversationParamsSchema,
  type ConversationListResponse,
} from '@data-agent/shared'
import { zValidator } from '@hono/zod-validator'
import type { AuthEnv } from '../auth-context'
import { getAuthenticatedUser } from '../auth-context'
import {
  createConversation,
  deleteConversation,
  getConversation,
  getConversationMessages,
  listConversations,
} from '../services/conversations'
import { ensureFileIndex } from '../services/file-ingest'
import {
  getConversationFile,
  toPersistedFileResponse,
} from '../services/workbook-store'

export function createConversationRoutes(): Hono<AuthEnv> {
  const app = new Hono<AuthEnv>()

  app.get('/conversations', (c) => {
    const user = getAuthenticatedUser(c)
    return c.json({
      conversations: listConversations(user.id),
    } satisfies ConversationListResponse)
  })

  app.post('/conversations', (c) => {
    const user = getAuthenticatedUser(c)
    return c.json(createConversation(user.id), 201)
  })

  app.get(
    '/conversations/:conversationId',
    zValidator('param', conversationParamsSchema),
    async (c) => {
      const user = getAuthenticatedUser(c)
      const conversation = getConversation(
        user.id,
        c.req.valid('param').conversationId,
      )
      if (!conversation) return c.json({ error: '未找到该对话' }, 404)
      const file = getConversationFile(user.id, conversation.id)
      const index = file ? ensureFileIndex(file) : undefined
      return c.json({
        conversation,
        messages: await getConversationMessages(conversation.id),
        file: file && index
          ? toPersistedFileResponse(file, {
              status: index.status,
              error: index.error,
            })
          : null,
      })
    },
  )

  app.delete(
    '/conversations/:conversationId',
    zValidator('param', conversationParamsSchema),
    async (c) => {
      const user = getAuthenticatedUser(c)
      const deleted = await deleteConversation(
        user.id,
        c.req.valid('param').conversationId,
      )
      return deleted
        ? c.json({ success: true })
        : c.json({ error: '未找到该对话' }, 404)
    },
  )

  return app
}
