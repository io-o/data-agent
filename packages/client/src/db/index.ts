import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import Database from 'better-sqlite3'
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite'
import { getDataAgentDataDir } from '../config'

type Persistence = {
  dataDir: string
  filesDir: string
  database: Database.Database
  checkpointer: SqliteSaver
}

let persistence: Persistence | undefined

function createPersistence(): Persistence {
  const dataDir = getDataAgentDataDir()
  const filesDir = resolve(dataDir, 'files')
  mkdirSync(filesDir, { recursive: true })

  const databasePath = resolve(dataDir, 'data-agent.sqlite')
  const database = new Database(databasePath)
  database.pragma('journal_mode = WAL')
  database.pragma('foreign_keys = ON')
  database.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      normalized_username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS auth_sessions_user_id_idx
      ON auth_sessions(user_id);
    CREATE INDEX IF NOT EXISTS auth_sessions_expires_at_idx
      ON auth_sessions(expires_at);

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      service TEXT NOT NULL CHECK(service = 'agent-stream'),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS conversations_user_updated_idx
      ON conversations(user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      conversation_id TEXT UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      size INTEGER NOT NULL,
      current_version INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS files_user_id_idx ON files(user_id);

    CREATE TABLE IF NOT EXISTS artifacts (
      id TEXT PRIMARY KEY,
      file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      version INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS artifacts_user_id_idx ON artifacts(user_id);
  `)

  const checkpointer = SqliteSaver.fromConnString(databasePath)
  checkpointer.db.pragma('journal_mode = WAL')
  checkpointer.db.pragma('foreign_keys = ON')
  return { dataDir, filesDir, database, checkpointer }
}

export function getPersistence(): Persistence {
  persistence ??= createPersistence()
  return persistence
}

export function closePersistenceForTests(): void {
  if (!persistence) return
  persistence.checkpointer.db.close()
  persistence.database.close()
  persistence = undefined
}
