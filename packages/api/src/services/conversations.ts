import { rm } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  coerceMessageText,
  type ConversationMessage,
  type ConversationSummary,
} from '@data-agent/shared'
import { getPersistence } from '../db'

type ConversationRow = {
  id: string
  title: string
  service: 'agent-stream'
  created_at: number
  updated_at: number
}

type StoredPathRow = {
  storage_path: string
}

const activeRuns = new Set<string>()

function toSummary(row: ConversationRow): ConversationSummary {
  return {
    id: row.id,
    title: row.title,
    service: row.service,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function createConversation(userId: string): ConversationSummary {
  const timestamp = Date.now()
  const conversation: ConversationSummary = {
    id: randomUUID(),
    title: '新对话',
    service: 'agent-stream',
    createdAt: timestamp,
    updatedAt: timestamp,
  }
  getPersistence().database
    .prepare(
      `INSERT INTO conversations
        (id, user_id, title, service, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      conversation.id,
      userId,
      conversation.title,
      conversation.service,
      timestamp,
      timestamp,
    )
  return conversation
}

export function listConversations(userId: string): ConversationSummary[] {
  const rows = getPersistence().database
    .prepare(
      `SELECT id, title, service, created_at, updated_at
       FROM conversations WHERE user_id = ?
       ORDER BY updated_at DESC`,
    )
    .all(userId) as ConversationRow[]
  return rows.map(toSummary)
}

export function getConversation(
  userId: string,
  conversationId: string,
): ConversationSummary | undefined {
  const row = getPersistence().database
    .prepare(
      `SELECT id, title, service, created_at, updated_at
       FROM conversations WHERE id = ? AND user_id = ?`,
    )
    .get(conversationId, userId) as ConversationRow | undefined
  return row ? toSummary(row) : undefined
}

export function touchConversation(
  userId: string,
  conversationId: string,
  firstMessage?: string,
): void {
  const title = firstMessage?.trim().slice(0, 30)
  getPersistence().database
    .prepare(
      `UPDATE conversations
       SET title = CASE WHEN title = '新对话' AND ? <> '' THEN ? ELSE title END,
           updated_at = ?
       WHERE id = ? AND user_id = ?`,
    )
    .run(title ?? '', title ?? '', Date.now(), conversationId, userId)
}

function getMessageRole(value: Record<string, unknown>): ConversationMessage['role'] | undefined {
  const explicitRole = value.role
  if (explicitRole === 'user' || explicitRole === 'assistant' || explicitRole === 'system') {
    return explicitRole
  }

  const type = value.type
  if (type === 'human') return 'user'
  if (type === 'ai') return 'assistant'
  if (type === 'system') return 'system'
  return undefined
}

export async function getConversationMessages(
  conversationId: string,
): Promise<ConversationMessage[]> {
  const tuple = await getPersistence().checkpointer.getTuple({
    configurable: { thread_id: conversationId },
  })
  const values = tuple?.checkpoint.channel_values
  if (!values || typeof values !== 'object' || !('messages' in values)) return []
  const messages = values.messages
  if (!Array.isArray(messages)) return []

  return messages.flatMap((message, index) => {
    if (!message || typeof message !== 'object') return []
    const value = message as Record<string, unknown>
    const role = getMessageRole(value)
    const content = coerceMessageText(value.content)
    if (!role || !content) return []
    return [{
      id: typeof value.id === 'string' && value.id ? value.id : `${role}-${index}`,
      role,
      content,
    }]
  })
}

function resolveStoredPath(storagePath: string): string | undefined {
  const { filesDir } = getPersistence()
  const path = resolve(filesDir, storagePath)
  return path.startsWith(`${filesDir}${sep}`) ? path : undefined
}

export async function deleteConversation(
  userId: string,
  conversationId: string,
): Promise<boolean> {
  if (!getConversation(userId, conversationId)) return false
  const database = getPersistence().database
  const storedPaths = [
    ...(database
      .prepare(
        `SELECT storage_path FROM files
         WHERE conversation_id = ? AND user_id = ?`,
      )
      .all(conversationId, userId) as StoredPathRow[]),
    ...(database
      .prepare(
        `SELECT storage_path FROM artifacts
         WHERE conversation_id = ? AND user_id = ?`,
      )
      .all(conversationId, userId) as StoredPathRow[]),
  ]
  database
    .prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?')
    .run(conversationId, userId)
  const checkpointer = getPersistence().checkpointer
  await checkpointer.getTuple({ configurable: { thread_id: conversationId } })
  await checkpointer.deleteThread(conversationId)
  await Promise.all(
    storedPaths.map(async ({ storage_path: storagePath }) => {
      const path = resolveStoredPath(storagePath)
      if (path) await rm(path, { force: true })
    }),
  )
  return true
}

export function acquireConversationRun(conversationId: string): boolean {
  if (activeRuns.has(conversationId)) return false
  activeRuns.add(conversationId)
  return true
}

export function releaseConversationRun(conversationId: string): void {
  activeRuns.delete(conversationId)
}
