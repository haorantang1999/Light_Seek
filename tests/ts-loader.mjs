import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, resolve } from 'node:path'

/**
 * Lightweight ESM hook for Node 22+/26 native TypeScript execution:
 * maps relative `.js` specifiers in `src/` (required by NodeNext) to `.ts` files when present.
 */
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      specifier.endsWith('.js') &&
      context.parentURL?.startsWith('file:')
    ) {
      const parentDir = dirname(fileURLToPath(context.parentURL))
      const tsCandidate = resolve(parentDir, `${specifier.slice(0, -3)}.ts`)
      if (existsSync(tsCandidate)) {
        return { url: pathToFileURL(tsCandidate).href, shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  },
})
