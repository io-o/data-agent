/*
 * @Author: Andrew Q
 * @Date: 2026-07-18 21:45:16
 * @LastEditors: Andrew Q
 * @LastEditTime: 2026-07-22 10:59:58
 * @Description: api
 */
import {
  agentSkillsResponseSchema,
  authResponseSchema,
  conversationDetailResponseSchema,
  conversationListResponseSchema,
  conversationSummarySchema,
  workbookFileResponseSchema,
  type AgentSkill,
  type AuthUser,
  type ConversationDetailResponse,
  type ConversationSummary,
  type WorkbookFileResponse,
} from '@data-agent/shared'

let currentUser: AuthUser | undefined

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return undefined
  }
}

function readErrorMessage(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || !('error' in value)) return undefined
  const error = (value as { error?: unknown }).error
  return typeof error === 'string' && error.trim() ? error : undefined
}

export async function fetchAgentSkills(): Promise<AgentSkill[]> {
  const response = await fetch('/api/skills')
  const payload = await readJson(response)

  if (!response.ok) {
    throw new Error(readErrorMessage(payload) ?? 'Skill 列表加载失败')
  }

  const parsed = agentSkillsResponseSchema.safeParse(payload)
  if (!parsed.success) {
    throw new Error('Skill 列表响应格式不合法')
  }

  return parsed.data.skills
}

export async function uploadSpreadsheet(
  file: File,
  conversationId?: string,
): Promise<WorkbookFileResponse> {
  const formData = new FormData()
  formData.append('file', file)
  if (conversationId) formData.append('conversationId', conversationId)

  const response = await fetch('/api/files', {
    method: 'POST',
    body: formData,
  })
  const payload = await readJson(response)

  if (!response.ok) {
    throw new Error(readErrorMessage(payload) ?? '文件上传失败')
  }

  const parsed = workbookFileResponseSchema.safeParse(payload)
  if (!parsed.success) {
    throw new Error('文件上传响应格式不合法')
  }

  return parsed.data
}

export async function authenticate(
  mode: 'login' | 'register',
  username: string,
  password: string,
): Promise<AuthUser> {
  const response = await fetch(`/api/auth/${mode}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  const payload = await readJson(response)
  if (!response.ok) {
    throw new Error(readErrorMessage(payload) ?? '认证失败')
  }
  const parsed = authResponseSchema.safeParse(payload)
  if (!parsed.success) throw new Error('认证响应格式不合法')
  currentUser = parsed.data.user
  return currentUser
}

export async function fetchCurrentUser(refresh = false): Promise<AuthUser> {
  if (!refresh && currentUser) return currentUser
  try {
    const response = await fetch('/api/auth/me')
    const payload = await readJson(response)
    if (!response.ok) throw new Error(readErrorMessage(payload) ?? '请先登录')
    const parsed = authResponseSchema.safeParse(payload)
    if (!parsed.success) throw new Error('用户响应格式不合法')
    currentUser = parsed.data.user
    return currentUser
  } catch (error) {
    currentUser = undefined
    throw error
  }
}

export async function logout(): Promise<void> {
  const response = await fetch('/api/auth/logout', { method: 'POST' })
  if (!response.ok) throw new Error('退出登录失败')
  currentUser = undefined
}

export async function fetchConversations(): Promise<ConversationSummary[]> {
  const response = await fetch('/api/conversations')
  const payload = await readJson(response)
  if (!response.ok) throw new Error(readErrorMessage(payload) ?? '对话列表加载失败')
  const parsed = conversationListResponseSchema.safeParse(payload)
  if (!parsed.success) throw new Error('对话列表响应格式不合法')
  return parsed.data.conversations
}

export async function createConversation(): Promise<ConversationSummary> {
  const response = await fetch('/api/conversations', { method: 'POST' })
  const payload = await readJson(response)
  if (!response.ok) throw new Error(readErrorMessage(payload) ?? '新建对话失败')
  const parsed = conversationSummarySchema.safeParse(payload)
  if (!parsed.success) throw new Error('新建对话响应格式不合法')
  return parsed.data
}

export async function fetchConversation(
  conversationId: string,
): Promise<ConversationDetailResponse> {
  const response = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
  )
  const payload = await readJson(response)
  if (!response.ok) throw new Error(readErrorMessage(payload) ?? '对话加载失败')
  const parsed = conversationDetailResponseSchema.safeParse(payload)
  if (!parsed.success) throw new Error('对话响应格式不合法')
  return parsed.data
}

export async function deleteConversation(conversationId: string): Promise<void> {
  const response = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
    { method: 'DELETE' },
  )
  if (!response.ok) throw new Error('删除对话失败')
}

export async function fetchWorkbookFile(
  fileId: string,
): Promise<WorkbookFileResponse> {
  const response = await fetch(`/api/files/${encodeURIComponent(fileId)}`)
  const payload = await readJson(response)

  if (!response.ok) {
    throw new Error(readErrorMessage(payload) ?? '文件状态查询失败')
  }

  const parsed = workbookFileResponseSchema.safeParse(payload)
  if (!parsed.success) {
    throw new Error('文件状态响应格式不合法')
  }

  return parsed.data
}
