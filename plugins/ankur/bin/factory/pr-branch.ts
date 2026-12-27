// `factory pr-branch`: a branch to open the PR from, with the project's own changes and none of the files ankur keeps for itself.
// The target branch keeps its history as it is. Never imports factory.ts, whose top-level await would make an import cycle.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { configOf, flat, listOf, need, refuse, str, usage } from '../core.ts'
import type { Flags, Obj } from '../core.ts'
import { gitOrFail, repoOf, run } from './cli.ts'

export const HOUSEKEEPING_TRAILER = 'Ankur-Housekeeping'
// The subjects of the commits the run procedure makes for itself, for a commit made without the trailer.
const SUBJECT = /^(chore\(ankur\)|chore\(agents\): add personas|docs\(req\))[:! ]?/
const ALWAYS = ['.claude/ankur.json', '.claude/truss.json'] // ankur-allow-truss: the old name of the config

const lines = (s: string, by = '\n'): string[] => s.split(by).filter((x) => x !== '')

export function cmdPrBranch(f: Flags): Obj {
  const repo = repoOf(f)
  const cfg = configOf(repo)
  const target = str(f, 'target') ?? (typeof cfg.target === 'string' ? cfg.target : run(repo, ['symbolic-ref', '-q', '--short', 'HEAD']).out)
  if (target === '') throw usage('pr-branch needs --target: no branch is checked out')
  const branch = need(f, 'branch')
  if (run(repo, ['check-ref-format', '--branch', branch]).status !== 0) throw usage(`bad --branch ${branch}`)
  const sha = (rev: string): string => run(repo, ['rev-parse', '--verify', '-q', '--end-of-options', `${rev}^{commit}`]).out
  const tip = sha(`refs/heads/${target}`)
  if (tip === '') throw refuse({ error: `no local branch ${target}` })
  const baseName = str(f, 'base') ?? `origin/${target}`
  const base = sha(baseName)
  if (base === '') throw refuse({ error: `no commit ${baseName}: fetch it, or name the PR's base with --base` })
  if (run(repo, ['merge-base', '--is-ancestor', base, tip]).status !== 0) throw refuse({ error: `${baseName} holds commits ${target} lacks: run git merge ${baseName} on ${target}, then run this again` })
  const old = sha(`refs/heads/${branch}`)
  if (branch === target || run(repo, ['worktree', 'list', '--porcelain']).out.split(/\r?\n/).includes(`branch refs/heads/${branch}`)) throw refuse({ error: `${branch} is checked out; pick another --branch` })
  if (old !== '' && f.force !== true) throw refuse({ error: `branch ${branch} exists; pass --force to build it again` })

  // A path is ankur's own when it is on the fixed list, or when every commit that changed it is housekeeping. One the base already
  // holds was adopted by the project, so its changes belong in the PR. --exclude and --keep name exceptions either way.
  const exclude = listOf(f, 'exclude').map(flat)
  const keep = new Set(listOf(f, 'keep').map(flat))
  const adopted = new Set(lines(gitOrFail(repo, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', base]), '\0'))
  const own = new Set<string>(ALWAYS)
  const mine = new Set<string>()
  const theirs = new Set<string>()
  const log = gitOrFail(repo, ['log', '--no-merges', `--format=%x1e%s%x1f%(trailers:key=${HOUSEKEEPING_TRAILER},valueonly,separator=%x2C)%x1f`, '-z', '--name-only', '--no-renames', `${base}..${tip}`])
  for (const rec of lines(log, '\x1e')) {
    const [subject = '', trailer = '', files = ''] = rec.split('\x1f')
    const to = trailer.trim() !== '' || SUBJECT.test(subject) ? mine : theirs
    for (const p of files.split(/[\0\n]/)) if (p !== '') to.add(p)
  }
  for (const p of mine) if (!theirs.has(p)) own.add(p)
  for (const p of [...own]) if (adopted.has(p) || keep.has(p)) own.delete(p)
  for (const p of exclude) own.add(p)
  const mixed = [...theirs].filter((p) => mine.has(p) && !own.has(p) && !adopted.has(p) && !keep.has(p))

  const tmp = mkdtempSync(path.join(tmpdir(), 'ankur-pr-'))
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(tmp, 'index') }
    const git = (args: string[], input?: string, more: NodeJS.ProcessEnv = {}): string => {
      const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...env, ...more }, windowsHide: true, maxBuffer: 256 * 1024 * 1024, ...(input === undefined ? {} : { input }) })
      if (r.status !== 0) throw refuse({ error: `git ${args[0]} failed: ${String(r.stderr ?? '').trim().slice(0, 400)}` })
      return String(r.stdout)
    }
    // each of ankur's own paths as the base has it: its entry there, or none
    const list = [...own]
    const has = git(['ls-tree', '-z', base, '--', ...list])
    const zero = '0'.repeat(base.length)
    const reset = list.map((p) => `0 ${zero}\t${p}\0`).join('') + lines(has, '\0').map((l) => l.replace(/^(\d+) \w+ (\w+)\t/, '$1 $2\t') + '\0').join('')
    let parent = base
    let tree = gitOrFail(repo, ['rev-parse', `${base}^{tree}`])
    const commits: { from: string; to: string; subject: string }[] = []
    // the target's own line, from where it holds the whole base
    for (const id of lines(gitOrFail(repo, ['rev-list', '--first-parent', '--ancestry-path', '--reverse', `${base}..${tip}`]))) {
      git(['read-tree', id])
      git(['update-index', '-z', '--index-info'], reset)
      const next = git(['write-tree']).trim()
      if (next === tree) continue
      const [an = '', ae = '', ad = ''] = gitOrFail(repo, ['show', '-s', '--format=%an%x1f%ae%x1f%aI', id]).split('\x1f')
      const message = git(['show', '-s', '--format=%B', id])
      parent = git(['commit-tree', next, '-p', parent], message, { GIT_AUTHOR_NAME: an, GIT_AUTHOR_EMAIL: ae, GIT_AUTHOR_DATE: ad.trim() }).trim()
      tree = next
      commits.push({ from: id, to: parent, subject: message.split('\n')[0] ?? '' })
    }
    if (commits.length === 0) throw refuse({ error: `${target} holds nothing over ${baseName} but ankur's own files: there is no PR to open` })
    gitOrFail(repo, ['update-ref', `refs/heads/${branch}`, parent, old === '' ? zero : old])
    const leftOut = lines(gitOrFail(repo, ['diff', '--name-only', '--no-renames', '-z', parent, tip]), '\0')
    return {
      ok: true, branch, head: parent, base, target, commits, leftOut,
      ...(mixed.length > 0 ? { mixed, mixedNote: 'these files were changed by ankur\'s own commits and by the work too, so they stay in the PR' } : {}),
      note: `${target} is unchanged and keeps ankur's own files. Push ${branch} and open the PR from it. Once it has merged, bring it back with git merge ${baseName} on ${target}, not a fast-forward.`,
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
