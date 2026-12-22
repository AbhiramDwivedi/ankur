// Crews in several repos of one workspace. A plan crew may name `repo`: the path, relative to the run's workspace folder, of
// the git repo its code lives in. A crew without it works in the run's own repo, the one whose git common dir holds the run dir (the
// home repo). A crew in another repo gets its worktree, branch, target, config and merge there, while the run dir, plan, inbox, ledger
// and every other shared file stay with the home repo: resolving the crew repo binds it to the run (core.ts bindRunHome).
// Never imports factory.ts, whose top-level await would make an import cycle.
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { bindRunHome, commonDir, flat, git, isObj, ownRunDirOf, refuse } from '../core.ts'
import type { Flags, Obj } from '../core.ts'
import { homeSessionDir, insideFolder, parseWorkspacePick, safeName, samePath, WORKSPACE_FILE } from '../../hooks/session-dir.ts'

const homeDir = (): string => process.env.HOME || process.env.USERPROFILE || os.homedir()
const real = (p: string): string | undefined => {
  try {
    // .native, as core.ts realOr: one spelling of a path (a Windows drive letter's case) on both sides of a compare
    return flat(realpathSync.native(p))
  } catch {
    return undefined
  }
}

// The workspace folder of the run in `dir` (<common>/ankur/<session>): the one its session picked a repo in, from the session's
// workspace.json in <home>/.claude/ankur/<session>. undefined when the session made no pick, so the run is not a workspace run.
export function runWorkspaceOf(dir: string): string | undefined {
  const sid = flat(dir).replace(/\/+$/, '').split('/').at(-1) ?? ''
  if (sid === '' || safeName(sid) !== sid) return undefined
  try {
    const p = `${homeSessionDir(homeDir(), sid)}/${WORKSPACE_FILE}`
    if (!existsSync(p)) return undefined
    const pick = parseWorkspacePick(readFileSync(p, 'utf8'))
    return pick === undefined ? undefined : real(pick.workspace)
  } catch {
    return undefined
  }
}

// The workspace folder the current session runs in, when that folder is no git repo and the session picked `home` in it: the session
// that runs this command (CLAUDE_CODE_SESSION_ID, which Claude Code sets in a Bash call and a subagent inherits) holds a workspace pick
// (`factory workspace --pick` refuses one in a git folder) whose repo is `home`, and the pick's folder is still outside git. Claude Code
// makes a member's `isolation: "worktree"` worktree from the session's own checkout, so in such a session that fails with "Cannot create
// agent worktree: not in a git repository" for a crew of the home repo: start gives a Workflow crew's members member-checkouts there
// instead, as for a crew in another repo. undefined when the session id is unset, when it holds no pick for `home`, or when the folder
// is now in git: nothing is guessed from the run dir, since a later session may run the run from the repo.
export function workspaceSessionOf(home: string, env: Record<string, string | undefined> = process.env): string | undefined {
  const pick = sessionPickOf(env)
  if (pick === undefined) return undefined
  const picked = real(pick.repo)
  const own = real(home)
  if (picked === undefined || own === undefined || !samePath(picked, own)) return undefined
  const ws = real(pick.workspace)
  try {
    return ws === undefined || git(ws, ['rev-parse', '--show-toplevel']).status === 0 ? undefined : ws
  } catch {
    return undefined
  }
}
// The workspace pick of the session that runs this command (CLAUDE_CODE_SESSION_ID, under HOME), or undefined.
function sessionPickOf(env: Record<string, string | undefined>): { workspace: string; repo: string } | undefined {
  const sid = env.CLAUDE_CODE_SESSION_ID
  if (sid === undefined || sid === '' || safeName(sid) !== sid) return undefined
  try {
    const p = `${homeSessionDir(env.HOME || env.USERPROFILE || os.homedir(), sid)}/${WORKSPACE_FILE}`
    return existsSync(p) ? parseWorkspacePick(readFileSync(p, 'utf8')) : undefined
  } catch {
    return undefined
  }
}
// The repo a command with no --repo works in when its cwd is in no git repo: the picked repo of the session that runs it, when the cwd
// is that pick's workspace folder or a folder inside it (the PM's own shell starts in the workspace folder) and no folder from the cwd
// up to the workspace folder holds a .git entry. undefined otherwise, so a command run from some unrelated folder, or from a repo whose
// git failed, is still refused.
export function sessionPickRepo(cwd: string, env: Record<string, string | undefined> = process.env): string | undefined {
  const pick = sessionPickOf(env)
  if (pick === undefined) return undefined
  const ws = real(pick.workspace)
  const here = real(cwd)
  const repo = real(pick.repo)
  if (ws === undefined || here === undefined || repo === undefined) return undefined
  if (!samePath(ws, here) && !insideFolder(ws, here)) return undefined
  // a folder from the cwd up to the workspace folder that holds a .git entry (a dir, or a worktree's file) is a repo whose git failed:
  // that is an error to show, never a reason to work in the picked repo instead
  for (let d = here; ; d = path.dirname(d)) {
    if (existsSync(`${d}/.git`)) return undefined
    if (samePath(d, ws) || path.dirname(d) === d) break
  }
  try {
    const top = git(repo, ['rev-parse', '--show-toplevel'])
    return top.status === 0 && real(top.out) !== undefined && samePath(real(top.out) as string, repo) ? repo : undefined
  } catch {
    return undefined
  }
}
// The usage error of a command with no --repo whose cwd is in no git repo and in no workspace the session picked a repo in.
export const NO_REPO = "no --repo and the cwd is not in a git repository; in a workspace folder, pick the run's repo with `factory workspace --pick <repo> --dir <ankur dir>` or pass --repo"
// The refusal for a crew of the home repo that start cannot give member-checkouts in a workspace session (workspaceSessionOf): a solo or
// lean crew (direct) and a project manager path crew start their agents in Claude Code worktrees, which fork from the session's checkout.
export const workspaceSessionRefusal = (ws: string, home: string): string =>
  `this session runs in the workspace folder ${ws}, which is not a git repo, and this crew runs direct or on the project manager path, whose agents take Claude Code worktrees from the session's checkout, so they would fail with "Cannot create agent worktree: not in a git repository". Give it process full and ## Engine workflow so its members work in member checkouts, or start Claude Code in the home repo ${flat(home)} and run start there`

export type CrewRepo = { repo: string; cross: boolean } | { error: string }

// The repo crew `spec` (its plan `repo` value) works in, for the run in `dir` whose home repo is `home`. A missing or empty spec is the
// home repo. Otherwise it must be a relative path inside the run's workspace that names a repo's main checkout: no `..`, no absolute
// path, no link out of the workspace, no linked worktree. A spec that names the home repo itself is the home repo. A crew repo found
// here is bound to the run, so the shared store of this process follows the run.
export function resolveCrewRepo(dir: string, home: string, spec: unknown, o: { workspace?: string; bind?: boolean } = {}): CrewRepo {
  if (spec === undefined || spec === null || spec === '') return { repo: home, cross: false }
  const bad = crewRepoSpecError(spec)
  if (bad !== undefined) return { error: bad }
  const s = (spec as string).replace(/\\/g, '/').replace(/\/+$/, '')
  const ws = o.workspace !== undefined ? real(o.workspace) : runWorkspaceOf(dir)
  if (ws === undefined) return { error: o.workspace !== undefined ? `repo ${spec}: the workspace ${flat(o.workspace)} does not exist` : `repo ${spec}: this run has no workspace pick, so its crews all work in ${flat(home)}; a crew names another repo only in a run started from a workspace folder` }
  const target = real(path.join(ws, s))
  if (target === undefined) return { error: `repo ${spec}: ${flat(path.join(ws, s))} does not exist` }
  if (!insideFolder(ws, target)) return { error: `repo ${spec}: ${target} is not inside the workspace ${ws}` }
  const top = git(target, ['rev-parse', '--show-toplevel'])
  if (top.status !== 0 || real(top.out) === undefined || !samePath(real(top.out) as string, target)) return { error: `repo ${spec}: ${target} is not the top of a git repo` }
  const dirs = git(target, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'])
  const [gitDir, common] = dirs.out.split('\n').map((l) => real(l.trim()))
  if (dirs.status !== 0 || gitDir === undefined || common === undefined || !samePath(gitDir, common)) return { error: `repo ${spec}: ${target} is a linked worktree; name the repo's main checkout` }
  const homeCommon = real(commonDir(home))
  if (homeCommon !== undefined && samePath(homeCommon, common)) return { repo: home, cross: false }
  if (o.bind !== false) bindRunHome(target, path.dirname(flat(dir)), home)
  return { repo: target, cross: true }
}

// What is wrong with a plan crew's `repo` value as written, before any folder is looked at; undefined when nothing is.
export function crewRepoSpecError(spec: unknown): string | undefined {
  if (typeof spec !== 'string') return 'repo must be a string: a repo path relative to the workspace folder'
  const s = spec.replace(/\\/g, '/').replace(/\/+$/, '')
  if (path.isAbsolute(s) || /^[A-Za-z]:/.test(s)) return `repo ${spec} must be relative to the workspace folder, not an absolute path`
  if (s.split('/').some((part) => part === '' || part === '.' || part === '..')) return `repo ${spec} must be a plain relative path, with no empty, . or .. part`
  return undefined
}

// The plan crew `slug` of the run in `dir`, or undefined.
function planCrew(dir: string, slug: string): Obj | undefined {
  try {
    const plan = JSON.parse(readFileSync(`${dir}/plan.json`, 'utf8'))
    return isObj(plan) && Array.isArray(plan.crews) ? plan.crews.find((c: unknown) => isObj(c) && c.slug === slug) : undefined
  } catch {
    return undefined
  }
}

// The repo crew `slug` works in. Refuses (exit 1) a crew whose `repo` does not resolve, so no git command runs in the wrong repo.
export function crewRepoOf(dir: string, home: string, slug: string): { repo: string; cross: boolean } {
  const r = resolveCrewRepo(dir, home, planCrew(dir, slug)?.repo)
  if ('error' in r) throw refuse({ ok: false, slug, why: 'crew-repo', error: r.error })
  return r
}

// A command run with --repo <crew repo> and --dir <run dir> (a stage call of a crew in another repo) binds that repo to the run, so
// its shared store is the run's. Only a repo some plan crew names is bound. When the run dir is a workspace run's (its plan names a
// crew repo and its session picked a workspace) and --repo is neither the run's own repo nor a crew repo it names, the command is refused: run on, it would write a
// second shared store in that repo's .git and the run would never see it.
export function bindFromFlags(f: Flags): void {
  const dir = typeof f.dir === 'string' ? f.dir : undefined
  const repo = typeof f.repo === 'string' ? f.repo : undefined
  if (dir === undefined || repo === undefined || !path.isAbsolute(dir) || !existsSync(`${dir}/plan.json`)) return
  let plan: unknown
  let mine: string | undefined
  let root: string
  try {
    root = real(path.dirname(flat(dir))) ?? path.dirname(flat(dir))
    if ((real(ownRunDirOf(repo)) ?? ownRunDirOf(repo)) === root) return
    mine = real(commonDir(repo))
    plan = JSON.parse(readFileSync(`${dir}/plan.json`, 'utf8'))
  } catch {
    return // an unreadable plan or a repo git cannot read binds nothing; the command then fails on its own
  }
  if (!isObj(plan) || !Array.isArray(plan.crews)) return
  const named = plan.crews.filter((c: unknown) => isObj(c) && typeof c.repo === 'string' && c.repo !== '')
  if (named.length === 0) return
  // a dir no session picked a workspace for (a designer's scratch dir) is no workspace run's: nothing to bind or refuse
  const ws = runWorkspaceOf(dir)
  if (ws === undefined) return
  for (const c of named) {
    const top = real(path.join(ws, c.repo))
    if (top === undefined || !insideFolder(ws, top)) continue
    let theirs: string | undefined
    try {
      theirs = real(commonDir(top))
    } catch {
      continue
    }
    if (theirs !== undefined && theirs === mine) {
      bindRunHome(repo, root)
      return
    }
  }
  throw refuse({ ok: false, why: 'crew-repo', error: `--repo ${flat(repo)} is neither this run's repo nor a crew repo its plan names in the workspace, so its shared store would not be the run's` })
}

// The real git common dir of the home repo of the run in `dir`, read from where the run dir sits (<common>/ankur/<session>);
// undefined when the run dir is not inside a git common dir (a loose dir, as in a designer's scratch run).
export function runHomeCommon(dir: string): string | undefined {
  const c = real(path.dirname(path.dirname(flat(dir).replace(/\/+$/, ''))))
  if (c === undefined) return undefined
  let r: { status: number; out: string }
  try {
    r = git(c, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  } catch {
    return undefined
  }
  const got = r.status === 0 ? real(r.out) : undefined
  return got !== undefined && samePath(got, c) ? c : undefined
}

// Whether crew `slug` of the run in `dir` works in the checkout `repo` (any checkout of it: their real git common dirs match).
// 'mine' or 'other', or {error} when the crew's repo cannot be resolved. A crew with no plan `repo` works in the home repo; when the
// run dir does not say which repo that is, it is `repo` only in a run whose plan names no crew repo (a one-repo run). Binds nothing.
export function crewRepoIs(dir: string, slug: string, repo: string): 'mine' | 'other' | { error: string } {
  const spec = planCrew(dir, slug)?.repo
  let mine: string | undefined
  try {
    mine = real(commonDir(repo))
  } catch {
    mine = undefined
  }
  if (mine === undefined) return { error: `${flat(repo)} is not a git repo` }
  if (spec === undefined || spec === null || spec === '') {
    const home = runHomeCommon(dir)
    if (home !== undefined) return samePath(home, mine) ? 'mine' : 'other'
    return planNamesRepo(dir) ? { error: 'the run dir does not show which repo is the home repo' } : 'mine'
  }
  // `repo` stands in as the home repo here: a crew whose repo shares its common dir comes back as {repo, cross: false}
  const r = resolveCrewRepo(dir, repo, spec, { bind: false })
  if ('error' in r) return { error: r.error }
  return r.cross ? 'other' : 'mine'
}

// true when some plan crew of the run in `dir` names a `repo`
function planNamesRepo(dir: string): boolean {
  try {
    const plan = JSON.parse(readFileSync(`${dir}/plan.json`, 'utf8'))
    return isObj(plan) && Array.isArray(plan.crews) && plan.crews.some((c: unknown) => isObj(c) && typeof c.repo === 'string' && c.repo !== '')
  } catch {
    return false
  }
}
