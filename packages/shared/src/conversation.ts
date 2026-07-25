import { z } from 'zod'
import { workbookFileResponseSchema } from './chat'

export const conversationServiceSchema = z.literal('agent-stream')
export const conversationIdSchema = z.string().uuid()
export const conversationParamsSchema = z.object({
  conversationId: conversationIdSchema,
})

export const conversationSummarySchema = z.object({
  id: conversationIdSchema,
  title: z.string().min(1).max(30),
  service: conversationServiceSchema,
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
})

export const conversationListResponseSchema = z.object({
  conversations: z.array(conversationSummarySchema),
})

export const conversationMessageSchema = z.object({
  id: z.string().min(1),
  role: z.enum(['user', 'assistant', 'system']),
  content: z.string(),
})

export const conversationDetailResponseSchema = z.object({
  conversation: conversationSummarySchema,
  messages: z.array(conversationMessageSchema),
  file: workbookFileResponseSchema.nullable(),
})

export type ConversationSummary = z.infer<typeof conversationSummarySchema>
export type ConversationListResponse = z.infer<
  typeof conversationListResponseSchema
>
export type ConversationMessage = z.infer<typeof conversationMessageSchema>
export type ConversationDetailResponse = z.infer<
  typeof conversationDetailResponseSchema
>
