import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import type {
  DownloadArtifact,
  SpreadsheetCellEdit,
  WorkbookFileResponse,
} from '@data-agent/shared'
import { editXlsxCell, inspectXlsxPackage } from './xlsx-ooxml'
import {
  createWorkbookContext,
  type WorkbookContext,
} from './workbook-context'
import { getPersistence } from '../db'

export type WorkbookRecord = {
  fileId: string
  fileName: string
  originalBuffer: Buffer
  currentBuffer: Buffer
  sheetNames: string[]
  context: WorkbookContext
  currentVersion: number
  createdAt: number
  updatedAt: number
  userId?: string
  conversationId?: string
  storagePath?: string
  size?: number
}

export type PersistedFileRecord = {
  fileId: string
  userId: string
  conversationId: string
  fileName: string
  storagePath: string
  size: number
  currentVersion: number
  createdAt: number
  updatedAt: number
  buffer: Buffer
}

type FileRow = {
  id: string
  user_id: string
  conversation_id: string
  file_name: string
  storage_path: string
  size: number
  current_version: number
  created_at: number
  updated_at: number
}

type ArtifactRow = {
  id: string
  file_id: string
  user_id: string
  conversation_id: string
  file_name: string
  storage_path: string
  version: number
  created_at: number
}

export type StoredArtifact = DownloadArtifact & {
  fileId: string
  buffer: Buffer
  createdAt: number
  userId?: string
  conversationId?: string
  storagePath?: string
}

export type WorkbookEditCommit = {
  artifact: DownloadArtifact
  buffer: Buffer
  sheetNames: string[]
}

const workbookStore = new Map<string, WorkbookRecord>()
const artifactStore = new Map<string, StoredArtifact>()

function resolveFilePath(storagePath: string): string | undefined {
  const { filesDir } = getPersistence()
  const path = resolve(filesDir, storagePath)
  return path.startsWith(`${filesDir}${sep}`) ? path : undefined
}

function toPersistedFile(row: FileRow): PersistedFileRecord | undefined {
  const path = resolveFilePath(row.storage_path)
  if (!path) return undefined
  try {
    return {
      fileId: row.id,
      userId: row.user_id,
      conversationId: row.conversation_id,
      fileName: row.file_name,
      storagePath: row.storage_path,
      size: row.size,
      currentVersion: row.current_version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      buffer: readFileSync(path),
    }
  } catch {
    throw new Error('对话文件读取失败')
  }
}

function hydrateWorkbook(file: PersistedFileRecord): WorkbookRecord | undefined {
  const cached = workbookStore.get(file.fileId)
  if (cached) return cached
  if (!file.fileName.toLowerCase().endsWith('.xlsx')) return undefined
  return storeUploadedWorkbook(file.fileId, file.buffer, file.fileName, {
    userId: file.userId,
    conversationId: file.conversationId,
    storagePath: file.storagePath,
    size: file.size,
    currentVersion: file.currentVersion,
    createdAt: file.createdAt,
    updatedAt: file.updatedAt,
  })
}

function now(): number {
  return Date.now()
}

function normalizedXlsxName(fileName: string): string {
  const safeName = basename(fileName.trim() || 'upload.xlsx')
  return safeName.toLowerCase().endsWith('.xlsx') ? safeName : `${safeName}.xlsx`
}

function artifactFileName(fileName: string, version: number): string {
  const normalized = normalizedXlsxName(fileName)
  const base = normalized.slice(0, -'.xlsx'.length)
  return `${base}-modified-v${version}.xlsx`
}

export function storeUploadedWorkbook(
  fileId: string,
  buffer: Buffer,
  fileName: string,
  persisted?: {
    userId: string
    conversationId: string
    storagePath: string
    size: number
    currentVersion: number
    createdAt: number
    updatedAt: number
  },
): WorkbookRecord {
  if (!fileName.toLowerCase().endsWith('.xlsx')) {
    throw new Error('单元格修改功能仅支持 .xlsx 文件')
  }
  const info = inspectXlsxPackage(buffer)
  const context = createWorkbookContext(buffer, fileName)
  const timestamp = now()
  const record: WorkbookRecord = {
    fileId,
    fileName: normalizedXlsxName(fileName),
    originalBuffer: Buffer.from(buffer),
    currentBuffer: Buffer.from(buffer),
    sheetNames: info.sheetNames,
    context,
    currentVersion: persisted?.currentVersion ?? 0,
    createdAt: persisted?.createdAt ?? timestamp,
    updatedAt: persisted?.updatedAt ?? timestamp,
    userId: persisted?.userId,
    conversationId: persisted?.conversationId,
    storagePath: persisted?.storagePath,
    size: persisted?.size,
  }
  workbookStore.set(fileId, record)
  return record
}

export function storeConversationFile(input: {
  fileId: string
  userId: string
  conversationId: string
  fileName: string
  buffer: Buffer
}): PersistedFileRecord {
  const timestamp = now()
  const extension = extname(input.fileName).toLowerCase() || '.xlsx'
  const storagePath = join(
    input.userId,
    input.conversationId,
    `${input.fileId}${extension}`,
  )
  const path = resolveFilePath(storagePath)
  if (!path) throw new Error('文件存储路径无效')
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, input.buffer)
  try {
    getPersistence().database
      .prepare(
        `INSERT INTO files
          (id, user_id, conversation_id, file_name, storage_path, size,
           current_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        input.fileId,
        input.userId,
        input.conversationId,
        basename(input.fileName),
        storagePath,
        input.buffer.byteLength,
        timestamp,
        timestamp,
      )
  } catch (error) {
    rmSync(path, { force: true })
    throw error
  }
  const file: PersistedFileRecord = {
    ...input,
    fileName: basename(input.fileName),
    storagePath,
    size: input.buffer.byteLength,
    currentVersion: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
    buffer: Buffer.from(input.buffer),
  }
  try {
    hydrateWorkbook(file)
  } catch (error) {
    getPersistence().database
      .prepare('DELETE FROM files WHERE id = ? AND user_id = ?')
      .run(input.fileId, input.userId)
    rmSync(path, { force: true })
    throw error
  }
  return file
}

export function getOwnedFile(
  userId: string,
  fileId: string,
): PersistedFileRecord | undefined {
  const row = getPersistence().database
    .prepare(
      `SELECT id, user_id, conversation_id, file_name, storage_path, size,
              current_version, created_at, updated_at
       FROM files WHERE id = ? AND user_id = ?`,
    )
    .get(fileId, userId) as FileRow | undefined
  return row ? toPersistedFile(row) : undefined
}

export function getConversationFile(
  userId: string,
  conversationId: string,
): PersistedFileRecord | undefined {
  const row = getPersistence().database
    .prepare(
      `SELECT id, user_id, conversation_id, file_name, storage_path, size,
              current_version, created_at, updated_at
       FROM files WHERE conversation_id = ? AND user_id = ?`,
    )
    .get(conversationId, userId) as FileRow | undefined
  return row ? toPersistedFile(row) : undefined
}

export function listPersistedFiles(): PersistedFileRecord[] {
  const rows = getPersistence().database
    .prepare(
      `SELECT id, user_id, conversation_id, file_name, storage_path, size,
              current_version, created_at, updated_at
       FROM files`,
    )
    .all() as FileRow[]
  return rows.flatMap((row) => {
    const file = toPersistedFile(row)
    return file ? [file] : []
  })
}

export function getPersistedWorkbook(
  file: PersistedFileRecord,
): WorkbookRecord | undefined {
  return hydrateWorkbook(file)
}

export function getWorkbookRecord(fileId: string): WorkbookRecord | undefined {
  return workbookStore.get(fileId)
}

export function getStoredArtifact(
  artifactId: string,
  userId?: string,
): StoredArtifact | undefined {
  const cached = artifactStore.get(artifactId)
  if (cached && !userId) return cached
  const row = getPersistence().database
    .prepare(
      `SELECT id, file_id, user_id, conversation_id, file_name, storage_path,
              version, created_at
       FROM artifacts WHERE id = ?${userId ? ' AND user_id = ?' : ''}`,
    )
    .get(...(userId ? [artifactId, userId] : [artifactId])) as
      | ArtifactRow
      | undefined
  if (!row) return undefined
  if (cached && cached.userId === row.user_id) return cached
  const path = resolveFilePath(row.storage_path)
  if (!path) return undefined
  try {
    const artifact: StoredArtifact = {
      artifactId: row.id,
      fileId: row.file_id,
      userId: row.user_id,
      conversationId: row.conversation_id,
      fileName: row.file_name,
      storagePath: row.storage_path,
      downloadUrl: `/api/artifacts/${row.id}/download`,
      version: row.version,
      buffer: readFileSync(path),
      createdAt: row.created_at,
    }
    artifactStore.set(artifactId, artifact)
    return artifact
  } catch {
    throw new Error('产物文件读取失败')
  }
}

export function commitWorkbookCellEdit(
  fileId: string,
  expectedVersion: number,
  edit: SpreadsheetCellEdit,
): WorkbookEditCommit {
  const record = workbookStore.get(fileId)
  if (!record) throw new Error('未找到可编辑的 XLSX，请重新上传文件')
  if (record.currentVersion !== expectedVersion) {
    throw new Error('文件已被其他请求更新，请基于最新版本重试')
  }

  const result = editXlsxCell(record.currentBuffer, edit)
  const context = createWorkbookContext(result.buffer, record.fileName)
  if (record.currentVersion !== expectedVersion) {
    throw new Error('文件已被其他请求更新，本次修改未提交')
  }

  const version = expectedVersion + 1
  const artifactId = randomUUID()
  const fileName = artifactFileName(record.fileName, version)
  const artifact: StoredArtifact = {
    artifactId,
    fileId,
    fileName,
    downloadUrl: `/api/artifacts/${artifactId}/download`,
    version,
    buffer: Buffer.from(result.buffer),
    createdAt: now(),
    userId: record.userId,
    conversationId: record.conversationId,
  }
  if (record.userId && record.conversationId && record.storagePath) {
    const artifactStoragePath = join(
      record.userId,
      record.conversationId,
      'artifacts',
      `${artifactId}.xlsx`,
    )
    const artifactPath = resolveFilePath(artifactStoragePath)
    const workbookPath = resolveFilePath(record.storagePath)
    if (!artifactPath || !workbookPath) throw new Error('文件存储路径无效')
    mkdirSync(dirname(artifactPath), { recursive: true })
    writeFileSync(artifactPath, result.buffer)
    try {
      writeFileSync(workbookPath, result.buffer)
      getPersistence().database.transaction(() => {
        getPersistence().database
          .prepare(
            `UPDATE files SET current_version = ?, size = ?, updated_at = ?
             WHERE id = ? AND user_id = ?`,
          )
          .run(
            version,
            result.buffer.byteLength,
            artifact.createdAt,
            fileId,
            record.userId,
          )
        getPersistence().database
          .prepare(
            `INSERT INTO artifacts
              (id, file_id, user_id, conversation_id, file_name, storage_path,
               version, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            artifactId,
            fileId,
            record.userId,
            record.conversationId,
            fileName,
            artifactStoragePath,
            version,
            artifact.createdAt,
          )
      })()
      artifact.storagePath = artifactStoragePath
      record.size = result.buffer.byteLength
    } catch (error) {
      writeFileSync(workbookPath, record.currentBuffer)
      rmSync(artifactPath, { force: true })
      throw error
    }
  }
  artifactStore.set(artifactId, artifact)
  record.currentBuffer = Buffer.from(result.buffer)
  record.currentVersion = version
  record.sheetNames = result.sheetNames
  record.context = context
  record.updatedAt = artifact.createdAt

  return {
    artifact: {
      artifactId: artifact.artifactId,
      fileName: artifact.fileName,
      downloadUrl: artifact.downloadUrl,
      version: artifact.version,
    },
    buffer: Buffer.from(record.currentBuffer),
    sheetNames: [...record.sheetNames],
  }
}

export function toWorkbookFileResponse(
  record: WorkbookRecord,
  index: {
    status: WorkbookFileResponse['indexStatus']
    error?: string
  },
): WorkbookFileResponse {
  return {
    fileId: record.fileId,
    conversationId: record.conversationId,
    fileName: record.fileName,
    size: record.size,
    status: 'ready',
    sheetNames: [...record.sheetNames],
    sheets: record.context.sheets.map((sheet) => ({
      ...sheet,
      headers: [...sheet.headers],
    })),
    indexStatus: index.status,
    indexError: index.error,
  }
}

export function toPersistedFileResponse(
  file: PersistedFileRecord,
  index: {
    status: WorkbookFileResponse['indexStatus']
    error?: string
  },
): WorkbookFileResponse {
  const workbook = hydrateWorkbook(file)
  if (workbook) return toWorkbookFileResponse(workbook, index)
  return {
    fileId: file.fileId,
    conversationId: file.conversationId,
    fileName: file.fileName,
    size: file.size,
    status: 'ready',
    sheetNames: [],
    sheets: [],
    indexStatus: index.status,
    indexError: index.error,
  }
}

export function clearWorkbookStoreForTests(): void {
  workbookStore.clear()
  artifactStore.clear()
}
