// `factory workspace`: a run from a workspace, a folder that is not a git repo but holds checked-out repos and maybe other files.
// A run there works in exactly one of those repos, the session's pick. The pick is kept in the session's home-fallback ankur dir
// (hooks/session-dir.ts), never in the workspace folder, and from then on the hooks, the floor and every factory command treat
// the picked repo as the session's repo. Its run state lives where it always does, in <picked repo's git common dir>/ankur/<session>.
//
//   workspace --list [--workspace W] [--depth 1|2]   the git repos under W (default: the cwd), one object each; other entries are skipped
//   workspace --pick <repo> --dir <ankur dir> [--workspace W] [--force]   records the pick; prints the run dir to use from then on
//   workspace --show --dir <ankur dir> [--workspace W]   the pick, or none (a pick made for another folder than W, default the cwd, counts as none)
//
// <ankur dir> is the `[ankur] dir:` path: <home>/.claude/ankur/<session id> before a pick, the picked repo's run dir after it.
// Either names the session; the pick is always kept in the first. A second pick of another repo is refused while the first
// repo's plan is not finished, unless --force (only on the client's word: it leaves that run behind).
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { commonDir, flat, git, refuse, str, usage } from '../core.ts'
import type { Flags, Obj } from '../core.ts'
import { resolveConfigPath, resolveRunDir } from '../names.ts'
import { runFinished } from '../run-end.ts'
import { homeSessionDir, insideFolder, parseWorkspacePick, pickMatchesCwd, safeName, samePath, WORKSPACE_FILE } from '../../hooks/session-dir.ts'
import type { WorkspacePick } from '../../hooks/session-dir.ts'

// entries never looked into for repos: tool folders that hold many checkouts of their own
const SKIP = new Set(['node_modules', '.git'])
const SESSION_START_FILE = 'session-start.json'

export type WorkspaceRepo = {
  name: string // the repo's path relative to the workspace, forward slashes
  path: string
  branch: string | null
  remote: string | null
  dirty: number // changed or untracked paths
  lastCommit: string | null // ISO time of HEAD's commit
  ankurReady: boolean // has .claude/ankur.json (or the old name), so /ankur:init has run there
}

const real = (p: string): string => flat(realpathSync(p))

const isGitDir = (dir: string): boolean => existsSync(path.join(dir, '.git'))

// The workspace folder: --workspace, else the cwd. Refused when it is itself inside a git repo, which is not a workspace.
function workspaceOf(f: Flags): string {
  const given = str(f, 'workspace')
  const ws = given !== undefined && given !== '' ? given : spelledCwd()
  if (!path.isAbsolute(ws)) throw usage(`--workspace must be an absolute path, got ${ws}`)
  let resolved: string
  try {
    if (!statSync(ws).isDirectory()) throw new Error('not a directory')
    resolved = real(ws)
  } catch {
    throw usage(`cannot read workspace ${flat(ws)}`)
  }
  const r = git(resolved, ['rev-parse', '--show-toplevel'])
  if (r.status === 0 && r.out !== '') {
    throw refuse({ ok: false, why: 'in-git', workspace: resolved, repo: flat(r.out), note: 'this folder is inside a git repo: run in that repo as usual, no workspace pick is needed' })
  }
  return resolved
}

// The git checkouts directly under `ws` (and, with depth 2, one level further under plain folders), sorted by name.
// Hidden entries, node_modules and anything that is not a folder are skipped; a repo's own subfolders are never searched.
export function listRepos(ws: string, depth = 1): { repos: WorkspaceRepo[]; skipped: number } {
  const repos: WorkspaceRepo[] = []
  let skipped = 0
  const walk = (dir: string, rel: string, left: number): void => {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    for (const name of names.sort()) {
      const full = path.join(dir, name)
      const relName = rel === '' ? name : `${rel}/${name}`
      // a link is skipped, as the hook's workspace note skips it: it may point outside the workspace, where no pick is allowed
      let isDir = false
      try {
        isDir = !lstatSync(full).isSymbolicLink() && statSync(full).isDirectory()
      } catch {
        isDir = false
      }
      if (!isDir || name.startsWith('.') || SKIP.has(name)) {
        if (rel === '') skipped++
        continue
      }
      if (isGitDir(full)) repos.push(describe(full, relName))
      else if (left > 1) walk(full, relName, left - 1)
      else if (rel === '') skipped++
    }
  }
  walk(ws, '', depth)
  return { repos, skipped }
}

function describe(dir: string, name: string): WorkspaceRepo {
  const out = (args: string[]): string | null => {
    const r = git(dir, args)
    return r.status === 0 && r.out !== '' ? r.out : null
  }
  const status = git(dir, ['status', '--porcelain'])
  return {
    name,
    path: flat(dir),
    branch: out(['branch', '--show-current']),
    remote: out(['config', '--get', 'remote.origin.url']),
    dirty: status.status === 0 ? status.out.split('\n').filter((l) => l.trim() !== '').length : 0,
    lastCommit: out(['log', '-1', '--format=%cI']),
    ankurReady: existsSync(resolveConfigPath(dir)),
  }
}

// The folder this command runs in as the shell spells it: PWD when it is the same folder as the cwd (it keeps a link's name,
// which is how Claude Code names the session's cwd), else the cwd.
function spelledCwd(): string {
  const cwd = process.cwd()
  const pwd = process.env.PWD
  try {
    if (pwd !== undefined && pwd !== '' && path.isAbsolute(pwd) && samePath(real(pwd), real(cwd))) return flat(pwd)
  } catch {
    // an unreadable PWD falls back to the cwd
  }
  return flat(cwd)
}

const homeOf = (): string => flat(process.env.HOME || process.env.USERPROFILE || os.homedir())

// The session a `--dir` names, and its own dir, which holds the pick: <home>/.claude/ankur/<session id>. `--dir` may be that
// dir (the `[ankur] dir:` note before a pick) or the session's run dir in a repo, <common dir>/ankur/<session id> (the note
// after a pick), so the same `<ankur dir>` works before and after. A `.claude/ankur/<id>` dir outside this home is refused.
function sessionOfDir(dir: string): { sid: string; sessionDir: string } {
  if (!path.isAbsolute(dir)) throw usage(`--dir must be an absolute path, got ${dir}`)
  const parts = flat(dir).replace(/\/+$/, '').split('/')
  const sid = parts.at(-1) ?? ''
  if (!['ankur', 'truss'].includes(parts.at(-2) ?? '') || sid === '' || safeName(sid) !== sid) { // ankur-allow-truss
    throw usage(`--dir must be this session's ankur dir, as the [ankur] dir: note gives it; got ${flat(dir)}`)
  }
  const sessionDir = homeSessionDir(homeOf(), sid)
  if (parts.at(-3) === '.claude' && !samePath(parts.join('/'), sessionDir)) {
    throw usage(`--dir names a session dir outside your home (${sessionDir}); got ${flat(dir)}`)
  }
  // any other dir must be a run dir: <git common dir>/ankur/<session id>, so the folder above ankur holds a HEAD file
  if (!samePath(parts.join('/'), sessionDir) && !existsSync(path.join(parts.slice(0, -2).join('/') || '/', 'HEAD'))) {
    throw usage(`--dir must be this session's ankur dir, as the [ankur] dir: note gives it; ${flat(dir)} is not in a git dir`)
  }
  return { sid, sessionDir }
}

// The run dir a pick's repo had, or undefined when the repo is gone or no longer a repo.
function runDirOrNone(repo: string, sid: string): string | undefined {
  try {
    return runDirFor(repo, sid)
  } catch {
    return undefined
  }
}

function readPick(sessionDir: string): WorkspacePick | undefined {
  const file = path.join(sessionDir, WORKSPACE_FILE)
  if (!existsSync(file)) return undefined
  return parseWorkspacePick(readFileSync(file, 'utf8'))
}

// The run dir a session uses in a repo: <the repo's git common dir>/ankur/<session id>.
export const runDirFor = (repo: string, sid: string): string => flat(path.join(resolveRunDir(commonDir(repo)), safeName(sid)))

// A pick's run is still going when its run dir holds a plan.json that is readable and not finished.
function runGoing(dir: string): boolean {
  const plan = path.join(dir, 'plan.json')
  if (!existsSync(plan)) return false
  try {
    return !runFinished(JSON.parse(readFileSync(plan, 'utf8')))
  } catch {
    return true // a plan being written, or one that cannot be read, holds the pick
  }
}

export function cmdWorkspace(f: Flags): Obj {
  const modes = ['list', 'pick', 'show'].filter((m) => f[m] !== undefined)
  if (modes.length !== 1) throw usage('workspace takes exactly one of --list, --pick <repo>, --show')
  const mode = modes[0]

  if (mode === 'list') {
    const ws = workspaceOf(f)
    const d = f.depth === undefined ? 1 : Number(f.depth)
    if (d !== 1 && d !== 2) throw usage('--depth is 1 or 2')
    const { repos, skipped } = listRepos(ws, d)
    return { ok: true, workspace: ws, repos, skipped, note: repos.length === 0 ? 'no git repo here; clone one, or start Claude Code inside a repo' : 'pick the repo the goal belongs to; ask the client when the goal does not settle it' }
  }

  const givenDir = typeof f.dir === 'string' ? f.dir : undefined
  if (givenDir === undefined || givenDir === '') throw usage('--dir <ankur dir> is required')
  const { sid, sessionDir } = sessionOfDir(givenDir)

  if (mode === 'show') {
    const pick = readPick(sessionDir)
    if (pick === undefined) return { ok: true, picked: false, sessionDir }
    // the hooks count a pick only in the folder it was made for; --show says the same, so it never names a pick they ignore
    const here = str(f, 'workspace') || spelledCwd()
    let hereReal = flat(here)
    try {
      hereReal = real(here)
    } catch {
      // a folder that cannot be read is compared as spelled
    }
    if (!pickMatchesCwd(pick, here) && !samePath(pick.workspace, hereReal) && !insideFolder(pick.workspace, hereReal)) {
      return { ok: true, picked: false, sessionDir, stale: { workspace: pick.workspace, repo: pick.repo }, note: `this session's pick was made in ${pick.workspace}, not here; pick again to run here` }
    }
    const dir = runDirOrNone(pick.repo, sid)
    if (dir === undefined) return { ok: true, picked: true, workspace: pick.workspace, repo: pick.repo, dir: null, sessionDir, pickedAt: pick.pickedAt, note: 'the picked repo is gone or no longer a git repo: pick again' }
    return { ok: true, picked: true, workspace: pick.workspace, repo: pick.repo, dir, sessionDir, pickedAt: pick.pickedAt }
  }

  // --pick
  if (typeof f.pick !== 'string' || f.pick === '') throw usage('--pick takes the repo path')
  const ws = workspaceOf(f)
  const given = path.isAbsolute(f.pick) ? f.pick : path.join(ws, f.pick)
  let repo: string
  try {
    repo = real(given)
  } catch {
    throw usage(`cannot read repo ${flat(given)}`)
  }
  if (!insideFolder(ws, repo)) throw refuse({ ok: false, why: 'outside', workspace: ws, repo, note: 'the repo must be inside the workspace folder' })
  const top = git(repo, ['rev-parse', '--show-toplevel'])
  if (top.status !== 0 || top.out === '' || !samePath(real(top.out), repo)) {
    throw refuse({ ok: false, why: 'not-a-repo', repo, note: 'pick the top folder of a git checkout' })
  }
  const before = readPick(sessionDir)
  if (before !== undefined && !samePath(before.repo, repo) && f.force === undefined) {
    // a repo that is gone holds nothing; --force leaves a run behind on purpose (the client said so)
    const was = runDirOrNone(before.repo, sid)
    if (was !== undefined && runGoing(was)) {
      throw refuse({ ok: false, why: 'run-going', repo: before.repo, dir: was, note: 'this session has a plan in the repo it picked first that is not finished; finish it, or pass --force only when the client says to leave it' })
    }
  }
  const dir = runDirFor(repo, sid)
  mkdirSync(dir, { recursive: true })
  // the start time factory start measures its newer-than-session warnings from, written at session start into the session dir
  const startFile = path.join(sessionDir, SESSION_START_FILE)
  if (existsSync(startFile) && !existsSync(path.join(dir, SESSION_START_FILE))) copyFileSync(startFile, path.join(dir, SESSION_START_FILE))
  mkdirSync(sessionDir, { recursive: true })
  const spelled = flat(str(f, 'workspace') || spelledCwd())
  const pick: WorkspacePick = { v: 1, workspace: ws, repo, pickedAt: new Date().toISOString(), ...(samePath(spelled, ws) ? {} : { given: spelled }) }
  // the hooks read the pick back with the same parser, so a pick they would drop (a root folder, an odd path) is refused here
  const text = `${JSON.stringify(pick)}\n`
  if (parseWorkspacePick(text) === undefined) throw refuse({ ok: false, why: 'bad-pick', workspace: ws, repo, note: 'this workspace and repo cannot be recorded as a pick; start Claude Code inside the repo instead' })
  // written whole: a hook that reads it mid-write sees the old pick or the new one, never half
  const file = path.join(sessionDir, WORKSPACE_FILE)
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, text)
  renameSync(tmp, file)
  return {
    ok: true,
    workspace: ws,
    repo,
    dir,
    sessionDir,
    ankurReady: existsSync(resolveConfigPath(repo)),
    note: 'use dir as <ankur dir> and repo as <repo> from now on; run git as git -C <repo>',
  }
}
