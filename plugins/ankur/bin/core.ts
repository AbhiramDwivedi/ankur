// ankur contract-025 section 2, split in 0.32.0: the helpers every bin module shares (CliError, flags, JSON reads, git roots).
// Node built-ins and relative paths only; no module imports factory.ts, which has a top-level await. bin/store.ts re-exports this module.
import { spawnSync } from 'node:child_process'
import * as nodeFs from 'node:fs'
import path from 'node:path'
import { resolveConfigPath, resolveRunDir } from './names.ts'

// ==== core (moved unchanged from factory.ts) ====

export class CliError extends Error {
  code: number
  body: Record<string, unknown>
  constructor(code: number, body: Record<string, unknown>) {
    super(typeof body.error === 'string' ? body.error : JSON.stringify(body))
    this.code = code
    this.body = body
  }
}
export const usage = (message: string): CliError => new CliError(2, { error: message })
export const refuse = (body: Record<string, unknown>): CliError => new CliError(1, body)

export type Flags = Record<string, string | boolean | string[]>
export type Obj = Record<string, any>

// One bash word for a value printed in a command the client runs: left bare when it holds only safe characters, else
// single-quoted with each single quote written '\''. (audit-checks' own `shq` instead refuses a quote, so it stays apart.)
export const shellWord = (v: string): string => /^[A-Za-z0-9._\/:@%+=,-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`
export const flat =(p: string): string => String(p).replace(/\\/g, '/')

export const str = (f: Flags, key: string): string | undefined => {
  const v = f[key]
  if (v === undefined) return undefined
  if (typeof v !== 'string') throw usage(`--${key} needs a value`)
  return v
}
export const need = (f: Flags, key: string): string => {
  const v = str(f, key)
  if (v === undefined || v === '') throw usage(`missing --${key}`)
  return v
}
export const listOf = (f: Flags, key: string): string[] => {
  const v = f[key]
  if (v === undefined) return []
  if (v === true) throw usage(`--${key} needs a value`)
  return Array.isArray(v) ? v : [String(v)]
}

export const readText = (p: string): string => {
  try {
    return nodeFs.readFileSync(p, 'utf8')
  } catch (e) {
    throw usage(`cannot read ${flat(p)}: ${(e as Error).message}`)
  }
}
export const readJson = (p: string): any => {
  const text = readText(p)
  try {
    return JSON.parse(text.startsWith('﻿') ? text.slice(1) : text)
  } catch {
    throw usage(`${flat(p)} is not JSON`)
  }
}
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

// parseLabel lives in label.ts, which a hooks module may import; core.ts re-exports it for the bin callers.
export { parseLabel } from './label.ts'

// The repo's .claude/ankur.json as an object ({} when absent).
export function configOf(repo: string): Obj {
  const p = flat(resolveConfigPath(repo))
  if (!nodeFs.existsSync(p)) return {}
  const v = readJson(p)
  return isObj(v) ? v : {}
}

// A path key of ankur.json (featureMap, adrDir): a non-empty string that is relative and stays inside the repo (no `..` segment, no
// drive letter), as a clean repo-relative path with no leading ./ or trailing /; undefined for anything else. A Windows backslash
// is a separator: it is turned into `/` first, then the path is checked.
export function repoPathOf(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.trim() === '' || /[\r\n]/.test(v)) return undefined
  const p = v.trim().replace(/\\/g, '/')
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split('/').some((s) => s === '..')) return undefined
  const clean = p.replace(/^(\.\/)+/, '').replace(/\/+$/, '')
  return clean === '' ? undefined : clean
}

// The package name of a bare import specifier (`@scope/name/sub` -> `@scope/name`, `name/sub` -> `name`).
export const packageName = (spec: string): string => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/')
// True when the package.json nearest to `from` (walking up) declares `pkg` in any dependency list.
export function declares(from: string, pkg: string): boolean {
  for (let d = path.dirname(from); ; d = path.dirname(d)) {
    const p = `${d}/package.json`
    if (nodeFs.existsSync(p)) {
      try {
        const j = JSON.parse(nodeFs.readFileSync(p, 'utf8'))
        return ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].some((k) => isObj(j?.[k]) && Object.hasOwn(j[k], pkg))
      } catch {
        return false
      }
    }
    if (path.dirname(d) === d) return false
  }
}

// ==== git roots ====

// Runs git in `cwd` and returns status, trimmed stdout and stderr. Child process, no shell.
export function git(cwd: string, args: string[]): { status: number; out: string; err: string } {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], { cwd, encoding: 'utf8', windowsHide: true })
  if (r.error) throw usage(`git failed to run: ${r.error.message}`)
  return { status: r.status ?? 1, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() }
}
// <common>: the repo's git common dir as an absolute, forward-slash path. Outside git it is a usage error.
// Cached per process, keyed by the `repo` argument string; a failed lookup is never cached, so a later `git init` there is seen.
const commonDirCache = new Map<string, string>()
export function commonDir(repo: string): string {
  const hit = commonDirCache.get(repo)
  if (hit !== undefined) return hit
  const r = git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (r.status !== 0 || r.out === '') throw usage(`needs a git repo: ${flat(repo)}`)
  const dir = flat(r.out)
  commonDirCache.set(repo, dir)
  return dir
}
// S: where state shared by every session of the repo lives. A crew of a workspace run can work in another repo than the run's own
//; its factory commands get --repo <that repo> and --dir <the run dir>, and bindRunHome maps that repo's common dir to
// the run's ankur root, so the inbox, ledger, budget and every other shared file stay with the run. A repo never bound keeps its own.
const runHomes = new Map<string, { root: string; home?: string }>()
const realOr = (p: string): string => {
  try {
    return flat(nodeFs.realpathSync.native(p))
  } catch {
    return flat(p)
  }
}
// Binds crew repo `repo` to the run whose ankur root (<home common dir>/ankur) is `ankurRoot`; `home` is the run's home repo, when known.
export function bindRunHome(repo: string, ankurRoot: string, home?: string): void {
  runHomes.set(commonDir(repo), home === undefined ? { root: realOr(ankurRoot) } : { root: realOr(ankurRoot), home: flat(home) })
}
// true when `repo` is a crew repo bound to another repo's run in this process
export const boundToOtherRun = (repo: string): boolean => {
  try {
    const bound = runHomes.get(commonDir(repo))
    return bound !== undefined && bound.root !== realOr(ownRunDirOf(repo))
  } catch {
    return false
  }
}
export const ownRunDirOf = (repo: string): string => flat(resolveRunDir(commonDir(repo)))
export const runDirOf = (repo: string): string => runHomes.get(commonDir(repo))?.root ?? ownRunDirOf(repo)
// The home repo of the run `repo` is bound to: the one recorded at binding, else the main checkout of the git common dir that holds
// the run's ankur root. undefined for a repo bound to no other run.
export function runHomeOf(repo: string): string | undefined {
  if (!boundToOtherRun(repo)) return undefined
  const bound = runHomes.get(commonDir(repo))
  if (bound === undefined) return undefined
  if (bound.home !== undefined) return bound.home
  const r = git(path.dirname(bound.root), ['worktree', 'list', '--porcelain'])
  const line = r.status === 0 ? r.out.split('\n').find((l) => l.startsWith('worktree ')) : undefined
  if (line === undefined) return undefined
  bound.home = flat(line.slice('worktree '.length))
  return bound.home
}
// Config that belongs to the whole run, not to one crew's repo (budget, pricing, notify, intake): the home repo's ankur.json, also
// when `repo` is a crew repo of a workspace run. A crew repo's own ankur.json still sets its target, gates and checks.
export const runConfigOf = (repo: string): Obj => configOf(runHomeOf(repo) ?? repo)
export const sharedDir = (repo: string): string => `${runDirOf(repo)}/shared`
