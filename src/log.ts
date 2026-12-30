/**
 * Redacted, bounded operation logs for profile-changing work.
 * Never persist credentials: secret-looking fields are dropped and common token shapes in
 * free text are replaced before truncation.
 */
import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { stateDir } from './snapshot.js'

const SECRET_KEY = /(?:token|secret|password|passwd|authorization|cookie|api[-_]?key|npmrc)/i

/** Redact common credential shapes, then cap the text at max characters. */
export function redactText(input: unknown, max = 800): string {
  let text = typeof input === 'string' ? input : JSON.stringify(input)
  if (text === undefined) text = String(input)
  text = text
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/-]+=*/gi, '$1 [REDACTED]')
    .replace(/(\/\/)[^\s/@:]+:[^\s/@]+@/g, '$1[REDACTED]@')
    .replace(/((?:token|access_token|auth|key|password|secret)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/\b(npm_|ghp_|github_pat_)[A-Za-z0-9_]+/g, '[REDACTED]')
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/** Remove secret-bearing keys recursively and bound every string value. */
export function sanitizeLogValue(value: unknown, depth = 0, max = 800): unknown {
  if (depth > 6) return '[depth]'
  if (typeof value === 'string') return redactText(value, max)
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value
  if (Array.isArray(value)) return value.slice(0, 100).map(item => sanitizeLogValue(item, depth + 1, max))
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SECRET_KEY.test(key) ? '[REDACTED]' : sanitizeLogValue(item, depth + 1, max)
    }
    return out
  }
  return String(value)
}

export function operationsLogPath(profileDir: string): string {
  return join(stateDir(profileDir), 'operations.jsonl')
}

/** Append one sanitized JSONL record. Logging failures never break a transaction. */
export async function appendOperationLog(profileDir: string, action: string, details: Record<string, unknown>): Promise<void> {
  try {
    await mkdir(stateDir(profileDir), { recursive: true })
    const entry = { at: new Date().toISOString(), action, ...(sanitizeLogValue(details) as Record<string, unknown>) }
    await appendFile(operationsLogPath(profileDir), `${JSON.stringify(entry)}\n`, 'utf8')
  } catch {
    // The log is diagnostic; an unwritable log must not turn a successful change into failure.
  }
}
