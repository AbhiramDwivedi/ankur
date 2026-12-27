// Removing a git worktree so that nothing is left half-removed. On Windows a scanner or a process that is just ending can hold a
// file open: `git worktree remove` then deletes what it can, drops the registration and leaves the folder, which no later
// `git worktree prune` takes away. Never imports factory.ts, whose top-level await would make an import cycle.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import { flat, isObj, runDirOf } from '../core.ts'
import { writeJsonAtomic } from '../lock.ts'
import { run } from './cli.ts'
import { sleepSync } from './slot.ts'

const LOCKED = /permission denied|access is denied|being used by another process|directory not empty|failed to delete|invalid argument|device or resource busy|resource busy|unlink/i
const LEFT = (repo: string): string => `${runDirOf(repo)}/shared/worktree-leftovers.json`
type Note = { path: string; id: string }
function readNotes(repo: string): Note[] {
  try {
    const v: unknown = JSON.parse(readFileSync(LEFT(repo), 'utf8'))
    return Array.isArray(v) ? v.filter((n): n is Note => isObj(n) && typeof n.path === 'string' && typeof n.id === 'string') : []
  } catch {
    return []
  }
}

const fold = (p: string): string => (process.platform === 'win32' ? flat(p).toLowerCase() : flat(p))
export function registeredWorktrees(repo: string): Set<string> {
  return new Set(run(repo, ['worktree', 'list', '--porcelain']).out.split(/\r?\n/).filter((l) => l.startsWith('worktree ')).map((l) => fold(l.slice('worktree '.length))))
}

// The folder a note may name, or undefined: a real folder (never a link) directly under the main checkout's .claude/worktrees. The notes
// file sits where an agent can write, so a line in it is a claim to check and never an order to delete.
// The root itself must not run through a link: it would name folders of another repo. What is left for a forged note to reach is an
// unregistered folder in this repo's own worktrees dir, which whoever can write the note can delete without it.
function noteable(repo: string, p: string): string | undefined {
  const main = run(repo, ['worktree', 'list', '--porcelain']).out.split(/\r?\n/)[0] ?? ''
  if (!main.startsWith('worktree ')) return undefined
  try {
    if (!lstatSync(p).isDirectory()) return undefined
    const real = realpathSync.native(p)
    const root = path.join(realpathSync.native(main.slice('worktree '.length)), '.claude', 'worktrees')
    if (fold(realpathSync.native(root)) !== fold(root)) return undefined
    return fold(path.dirname(real)) === fold(root) ? flat(real) : undefined
  } catch {
    return undefined
  }
}
// Which folder it is, not only what it is called: a new folder of the same name is someone's work.
const identity = (p: string): string => {
  const s = lstatSync(p, { bigint: true })
  return `${s.dev}:${s.ino}`
}

export type RemoveOpts = { force?: boolean; tries?: number; waitMs?: number; git?: typeof run; rm?: (p: string) => void }
// Never throws: a folder that stays is temporary space, and the caller's result must not depend on it.
export const rmTree = (p: string): void => {
  try {
    rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch {
    // still held by another process
  }
}

// A scratch worktree the factory made for one check: whatever is in it is disposable. Safe to run twice.
export function dropWorktree(repo: string, wt: string): void {
  if (removeWorktree(repo, wt, { force: true }) !== 'left') rmTree(wt)
  run(repo, ['worktree', 'prune'])
}

// removed: gone, folder and registration. refused: git keeps it (real changes, a lock), and nothing was deleted. left: git let go of it
// and files are still held open; the folder is noted, and sweepLeftovers tries again.
export function removeWorktree(repo: string, wt: string, o: RemoveOpts = {}): 'removed' | 'refused' | 'left' {
  const git = o.git ?? run
  const rm = o.rm ?? rmTree
  const tries = o.tries ?? 5
  // git lists the real path, and `wt` can come through a link or a Windows short name; read now, while the folder is there
  const names = [fold(wt)]
  try {
    names.push(fold(realpathSync.native(wt)))
  } catch {
    // no folder: only git's own spelling can match
  }
  const registered = (): boolean => {
    const all = registeredWorktrees(repo)
    return names.some((n) => all.has(n))
  }
  const known = registered()
  for (let i = 0; i < tries && known; i++) {
    const r = git(repo, ['worktree', 'remove', ...(o.force === true ? ['--force'] : []), wt])
    if (r.status === 0) break
    if (!registered()) break
    // still registered: git refused before it deleted anything, or a held file stopped it
    if (!LOCKED.test(`${r.err}\n${r.out}`)) return 'refused'
    if (i === tries - 1) return 'refused'
    sleepSync(o.waitMs ?? 300)
  }
  if (!existsSync(wt)) {
    git(repo, ['worktree', 'prune'])
    return 'removed'
  }
  // only a folder git itself agreed to remove, just now, is deleted by hand
  if (!known || registered()) return 'refused'
  try {
    rm(wt)
  } catch {
    // still held: noted below
  }
  git(repo, ['worktree', 'prune'])
  if (!existsSync(wt)) return 'removed'
  try {
    const at = noteable(repo, wt)
    if (at !== undefined) {
      mkdirSync(path.dirname(LEFT(repo)), { recursive: true })
      writeJsonAtomic(LEFT(repo), [...readNotes(repo).filter((n) => n.path !== at), { path: at, id: identity(at) }])
    }
  } catch {
    // the note only makes a later sweep surer
  }
  return 'left'
}

// Whether a folder is what is left of a worktree git no longer knows: no .git, or a .git file whose admin dir is gone.
function orphaned(p: string): boolean {
  const g = `${p}/.git`
  if (!existsSync(g)) return true
  try {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(g, 'utf8'))
    return m !== null && !existsSync(path.resolve(p, m[1] as string))
  } catch {
    return false // a real .git dir: someone's repo
  }
}

// Deletes the folders removeWorktree noted, and names the ankur-* ones under .claude/worktrees that git no longer knows and nobody
// noted: those may hold work, so they are reported and never deleted.
export function sweepWorktrees(repo: string, rm: (p: string) => void = rmTree): { removed: string[]; left: string[]; halfRemoved: string[] } {
  run(repo, ['worktree', 'prune'])
  const known = registeredWorktrees(repo)
  const noted = new Map<string, string>()
  for (const n of readNotes(repo)) if (noteable(repo, n.path) === n.path) noted.set(n.path, n.id)
  const removed: string[] = []
  const left: string[] = []
  for (const [p, id] of noted) {
    if (!existsSync(p) || identity(p) !== id || known.has(fold(p)) || !orphaned(p)) continue
    try {
      rm(p)
    } catch {
      // still held
    }
    ;(existsSync(p) ? left : removed).push(p)
  }
  // written beside and renamed over, so a link put in its place is replaced and never written through
  if (existsSync(LEFT(repo))) writeJsonAtomic(LEFT(repo), left.map((p) => ({ path: p, id: noted.get(p) })))
  const root = `${flat(repo)}/.claude/worktrees`
  let names: string[] = []
  try {
    names = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.startsWith('ankur-')).map((e) => e.name)
  } catch {
    // no worktrees dir
  }
  const halfRemoved = names.map((n) => `${root}/${n}`).filter((p) => !known.has(fold(p)) && !left.includes(p) && orphaned(p))
  return { removed, left, halfRemoved }
}
