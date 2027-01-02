// Hermetic DSH home for each test process: keeps stateDir() out of the real ~/.dsh.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'sa-test-dsh-'))
process.env.DSH_HOME = home
process.on('exit', () => { try { rmSync(home, { recursive: true, force: true }) } catch { /* best effort */ } })
