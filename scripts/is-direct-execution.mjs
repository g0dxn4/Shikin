import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export function isDirectExecution(importMetaUrl, entryPoint = process.argv[1]) {
  if (!entryPoint) return false
  const entry = resolve(entryPoint)
  try {
    return realpathSync(fileURLToPath(importMetaUrl)) === realpathSync(entry)
  } catch {
    return pathToFileURL(entry).href === importMetaUrl
  }
}
