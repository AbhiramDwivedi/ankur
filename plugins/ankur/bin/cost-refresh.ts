// The floor's spend refresh: `node bin/cost-refresh.ts --dir <ankur dir> [--repo <repo>]` sweeps the run's transcripts and rewrites
// <ankur dir>/cost-summary.json (costRefreshOf in cost.ts), then prints one JSON line: {"ok":true,"swept":true} or {"ok":true,"swept":false,"why":...}.
// The hooks' one-minute heartbeat runs it (costRefresh in hooks/register.ts). A script of its own, not a factory.ts command: the hook runs
// nothing else of the CLI, and the dispatcher's start-up and plan-stage refresh are not needed for a sweep. Exit 1 with {ok:false,error} on a throw.

import { realpathSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { costRefreshOf } from './cost.ts'

/** --dir and --repo, each with its value; anything else is ignored. */
export function refreshFlagsOf(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    if ((a === '--dir' || a === '--repo') && argv[i + 1] !== undefined) out[a.slice(2)] = argv[++i] as string
  }
  return out
}

function main(): void {
  try {
    process.stdout.write(JSON.stringify({ ok: true, ...costRefreshOf(refreshFlagsOf(process.argv.slice(2))) }) + '\n')
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, error: (err as Error).message }) + '\n')
    process.exitCode = 1
  }
}

// import.meta.main needs Node 24.2+; the realpath argv[1] check is the one factory.ts uses and works on 24.0 and 24.1.
const isMain = (): boolean => {
  try {
    return process.argv[1] !== undefined && pathToFileURL(realpathSync(process.argv[1])).href === pathToFileURL(realpathSync(fileURLToPath(import.meta.url))).href
  } catch {
    return false
  }
}
if (isMain()) main()
