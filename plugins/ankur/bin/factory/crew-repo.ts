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
