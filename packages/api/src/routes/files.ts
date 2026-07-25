import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import {
  conversationIdSchema,
  type WorkbookFileResponse,
} from '@data-agent/shared'
import {
  createPendingFileRecord,
  ensureFileIndex,
  getFileRecord,
  runIngestExcelJob,
} from '../services/file-ingest'
import {
  getStoredArtifact,
  getConversationFile,
  getOwnedFile,
  storeConversationFile,
  toPersistedFileResponse,
} from '../services/workbook-store'
import { EXCEL_MAX_FILE_BYTES } from '../services/excel-parser'
import type { AuthEnv } from '../auth-context'
import { getAuthenticatedUser } from '../auth-context'
import {
  createConversation,
  getConversation,
} from '../services/conversations'

const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

function fileResponse(
  userId: string,
  fileId: string,
): WorkbookFileResponse | undefined {
  const file = getOwnedFile(userId, fileId)
  if (!file) return undefined
  const index = getFileRecord(fileId) ?? ensureFileIndex(file)
  return toPersistedFileResponse(file, {
    status: index.status,
    error: index.error,
  })
}

function contentDisposition(fileName: string): string {
  const fallback = fileName.replace(/[^a-zA-Z0-9._-]/g, '_') || 'modified.xlsx'
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
}

export function createFilesRoutes(): Hono<AuthEnv> {
  const app = new Hono<AuthEnv>()

  app.get('/files/:fileId', (c) => {
    const response = fileResponse(
      getAuthenticatedUser(c).id,
      c.req.param('fileId'),
    )
    return response
      ? c.json(response)
      : c.json({ error: '未找到该 fileId' }, 404)
  })

  app.post('/files', async (c) => {
    let fileId: string | undefined
    try {
      const form = await c.req.formData()
      const user = getAuthenticatedUser(c)
      const file = form.get('file')
      if (!(file instanceof File)) {
        return c.json({ error: '请使用 multipart 字段名 file 上传文件' }, 400)
      }

      const fileName = file.name?.trim() || 'upload.xlsx'
      const lower = fileName.toLowerCase()
      if (!lower.endsWith('.xlsx') && !lower.endsWith('.xls')) {
        return c.json({ error: '仅支持 .xlsx 或 .xls 文件' }, 400)
      }
      if (file.size > EXCEL_MAX_FILE_BYTES) {
        const mb = Math.floor(EXCEL_MAX_FILE_BYTES / (1024 * 1024))
        return c.json({ error: `文件过大，单文件不超过 ${mb}MB` }, 400)
      }

      fileId = randomUUID()
      const buffer = Buffer.from(await file.arrayBuffer())
      const requestedConversationId = form.get('conversationId')
      const parsedConversationId = requestedConversationId
        ? conversationIdSchema.safeParse(requestedConversationId)
        : undefined
      if (parsedConversationId && !parsedConversationId.success) {
        return c.json({ error: 'conversationId 格式错误' }, 400)
      }
      let conversation =
        parsedConversationId?.success
          ? getConversation(user.id, parsedConversationId.data)
          : undefined
      if (requestedConversationId && !conversation) {
        return c.json({ error: '未找到该对话' }, 404)
      }
      conversation ??= createConversation(user.id)
      if (getConversationFile(user.id, conversation.id)) {
        conversation = createConversation(user.id)
      }
      storeConversationFile({
        fileId,
        userId: user.id,
        conversationId: conversation.id,
        fileName,
        buffer,
      })
      createPendingFileRecord(fileId, fileName)

      void runIngestExcelJob(fileId, buffer, fileName, 0).catch(() => undefined)
      const response = fileResponse(user.id, fileId)
      if (!response) throw new Error('上传记录创建失败')
      return c.json(response)
    } catch (error) {
      const message = error instanceof Error ? error.message : '文件上传失败'
      return c.json({ error: message, ...(fileId ? { fileId } : {}) }, 400)
    }
  })

  app.get('/artifacts/:artifactId/download', (c) => {
    const artifact = getStoredArtifact(
      c.req.param('artifactId'),
      getAuthenticatedUser(c).id,
    )
    if (!artifact) return c.json({ error: '下载产物不存在或已失效' }, 404)
    return c.body(new Uint8Array(artifact.buffer), 200, {
      'Content-Type': XLSX_MIME,
      'Content-Disposition': contentDisposition(artifact.fileName),
      'Cache-Control': 'no-store',
      'Content-Length': String(artifact.buffer.byteLength),
    })
  })

  return app
}
