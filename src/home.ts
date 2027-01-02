/**
 * Resolve the DSH home for superagent-stack owned state. A non-empty, trimmed
 * DSH_HOME wins; otherwise the legacy ~/.dsh root is used.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'

export function resolveDshHome(env: NodeJS.ProcessEnv = process.env): string {
  const h = (env.DSH_HOME ?? '').trim()
  return h || join(homedir(), '.dsh')
}
