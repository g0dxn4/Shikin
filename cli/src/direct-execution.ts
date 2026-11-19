import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// True when the module at `importMetaUrl` is the process entry point. Node reports the canonical
// module URL while process.argv[1] keeps the path as typed, so a symlinked bin (npm/pnpm global
// links, manual `ln -s`) must be compared by real path, not lexically.
export function isDirectExecution(importMetaUrl: string, entryPoint = process.argv[1]): boolean {
  if (!entryPoint) return false
  const entry = resolve(entryPoint)
  try {
    return realpathSync(fileURLToPath(importMetaUrl)) === realpathSync(entry)
  } catch {
    return pathToFileURL(entry).href === importMetaUrl
  }
}
