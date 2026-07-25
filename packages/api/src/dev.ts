import app from './index'
import { restoreFileIndexes } from './services/file-ingest'

void restoreFileIndexes().catch((error: unknown) => {
  console.error('恢复文件索引失败', error)
})

export default app
