import path from 'node:path'
import ts from 'typescript'

// Fallow's graph omits type-only edges when checking cycles. Use the same alias
// and extension resolution as the compiler, but keep those source dependencies.
function findSourceCycle(root) {
  const { config } = ts.readConfigFile(path.join(root, 'tsconfig.json'), ts.sys.readFile)
  const { options } = ts.convertCompilerOptionsFromJson(config.compilerOptions, root)
  const cache = ts.createModuleResolutionCache(root, (file) => file, options)
  const files = ts.sys.readDirectory(root, ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
    ['**/node_modules/**', '**/dist/**', 'cli/web/**'], ['*', 'src/**/*', 'cli/**/*', 'packages/finance-core/src/**/*',
      'scripts/**/*', 'e2e/**/*', 'designs/**/*']).map((file) => path.normalize(file))
  const source = new Set(files)
  const visited = new Set()
  const visiting = new Set()

  function visit(file) {
    if (visiting.has(file)) {
      const stack = [...visiting]
      return [...stack.slice(stack.indexOf(file)), file].map((item) => path.relative(root, item))
    }
    if (visited.has(file)) return
    visiting.add(file)
    const { importedFiles } = ts.preProcessFile(ts.sys.readFile(file), true, true)
    for (const { fileName: spec } of importedFiles) {
      if (!spec.startsWith('.') && !spec.startsWith('@/')) continue
      const literal = path.resolve(path.dirname(file), spec)
      const resolved = source.has(literal) ? literal :
        ts.resolveModuleName(spec, file, options, ts.sys, cache).resolvedModule?.resolvedFileName
      const target = resolved && path.normalize(resolved)
      if (source.has(target)) {
        const cycle = visit(target)
        if (cycle) return cycle
      }
    }
    visiting.delete(file)
    visited.add(file)
  }

  for (const file of files) {
    const cycle = visit(file)
    if (cycle) return cycle
  }
}

const cycle = findSourceCycle(process.cwd())
if (cycle) {
  console.error(`Circular dependency: ${cycle.join(' → ')}`)
  process.exitCode = 1
}
