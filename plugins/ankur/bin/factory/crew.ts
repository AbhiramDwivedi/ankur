// The crew git commands: sync, integrate, mark-merged, owns-check, owns-extend and tests-check. Moved unchanged from
// bin/factory.ts (0.31.0 item 5). Never imports factory.ts, whose top-level await would make an import cycle.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { acceptanceCommand } from './goal-file.ts'
import path from 'node:path'
import { configOf, isObj, need, refuse, repoPathOf, str, usage } from '../core.ts'
import type { Flags, Obj } from '../core.ts'
import { withLock } from '../lock.ts'
import { closeIfRunEnded } from '../inbox.ts'
import { concludeFrontmatterMerge, docOfFragment } from '../fragments.ts'
import { CREW_STATE, knowledgeShas, readQuiet } from './decisions.ts'
import { releaseSlot, runWorktreeSetup, setupFailure } from '../worktree-setup.ts'
import { frontmatter, ownStampFragment, ruleBookkeepingOnly, withoutBookkeeping } from './rule-bookkeeping.ts'
import { gateGit, knowledgeConfigRefusal, preMergeOf } from './knowledge-cmds.ts'
import { baseOf, crewBranch, crewWorktree, dirOf, gitOrFail, repoOf, run } from './cli.ts'
import { loadPlan, patchPlan, savePlan } from './plan-file.ts'
import { docKeysOf, knowledgeCfgOf, settingsOf } from './settings.ts'
import { appendDecision } from './log.ts'
import { crewRepoOf } from './crew-repo.ts'
import { removeWorktree } from './worktree-remove.ts'
import { excludeScratch, retireCheckouts, worktreesOf } from './retire.ts'
import { isAbsolutePath, safeName } from '../../hooks/session-dir.ts'

// The existing crew worktree for --slug, and the repo and target it belongs to.
function crewCtx(f: Flags): { dir: string; repo: string; slug: string; wt: string; target: string } {
  const dir = dirOf(f)
  const slug = need(f, 'slug')
  // the repo the crew works in: the run's own, or the crew's `repo` in the workspace
  const repo = crewRepoOf(dir, repoOf(f), slug).repo
  const wt = crewWorktree(repo, slug)
  if (!existsSync(wt)) throw usage(`no crew worktree for ${slug} at ${wt}`)
  return { dir, repo, slug, wt, target: settingsOf(repo, dir).target }
}
// Runs a merge in the worktree; on conflict leaves it in progress and refuses with the conflicting paths.
export function mergeIn(wt: string, args: string[]): Obj {
  // rerere off: a user's remembered resolution must not stage a file and fail the merge before the frontmatter rule runs
  const r = run(wt, ['-c', 'rerere.enabled=false', 'merge', '--no-edit', ...args])
  // A conflict confined to YAML frontmatter (two crews re-stamping `verified`, adding `sources`) resolves itself
  if (r.status !== 0 && concludeFrontmatterMerge(wt).concluded) return { merged: true, head: gitOrFail(wt, ['rev-parse', 'HEAD']), frontmatterResolved: true }
  if (r.status !== 0) {
    const conflicts = run(wt, ['diff', '--name-only', '--diff-filter=U']).out.split('\n').filter(Boolean)
    if (conflicts.length === 0) throw usage(`git merge ${args.join(' ')} failed: ${r.err || r.out}`)
    throw refuse({ merged: false, conflicts })
  }
  return { merged: true, head: gitOrFail(wt, ['rev-parse', 'HEAD']) }
}
export function cmdSync(f: Flags): Obj {
  const c = crewCtx(f)
  // An unconcluded operation (the resolver's merge) is the resolver's to conclude, so sync refuses before any merge
  const inProgress = operationInProgress(c.wt)
  if (inProgress !== undefined) {
    const conflicts = run(c.wt, ['diff', '--name-only', '--diff-filter=U']).out.split('\n').filter(Boolean)
    throw refuse({ merged: false, conflicts, inProgress, why: `a ${inProgress} is in progress in ${c.wt}; conclude or abort it before syncing ${c.target}` })
  }
  return syncTarget(c)
}
// Commits in HEAD..branch whose message has a `Ankur-Crew:` or `Ankur-Role:` line that git's trailer parser doesn't see:
// a blank line inside the trailer block, or between it and a later trailer. QC reads the role with
// %(trailers:key=Ankur-Role), so such a commit would fail as a role violation. `<sha> <subject>` each; a commit the target already
// holds (another crew's landed work) never counts. [] when the range can't be read.
export function unparsedTrailers(wt: string, target: string, branch: string): string[] {
  // The old Truss-* trailers (commits made before the 0.36.0 rename) count too. // ankur-allow-truss
  const r = run(wt, ['log', '--format=%H %s%x1f%(trailers:key=Ankur-Crew,valueonly)%(trailers:key=Truss-Crew,valueonly)%x1f%(trailers:key=Ankur-Role,valueonly)%(trailers:key=Truss-Role,valueonly)%x1f%B%x1e', `HEAD..${branch}`, '--not', notTarget(wt, target)]) // ankur-allow-truss
  // Keeps its [] contract on an unreadable range, though that is not fail-open: cmdIntegrate runs `untrailered` next, which walks
  // the same range (same exclusion) and refuses fail-closed when it cannot be read, so the unchecked trailers never merge.
  if (r.status !== 0) return []
  const missed = (parsed: string | undefined, key: string, body: string | undefined): boolean => String(parsed).trim() === '' && new RegExp(`^(Ankur|Truss)-${key}:`, 'm').test(String(body)) // ankur-allow-truss
  return r.out.split('\x1e').map((rec) => rec.replace(/^\n/, '').split('\x1f')).filter((x) => x.length === 4)
    .filter(([, crew, role, body]) => missed(crew, 'Crew', body) || missed(role, 'Role', body)).map(([id]) => String(id))
}
// Non-merge commits in HEAD..branch that the target does not hold and that carry neither Ankur-Crew nor Ankur-Role, `<sha> <subject>`
// each; [] when the range can't be read. A commit already in the target (a main commit that reached the branch by a merge) never counts.
// The ref to exclude for a target: a local branch first, else the target as git names it (origin/main): `refs/heads/origin/main` is a fatal error, which used to read as no commits.
function notTarget(wt: string, target: string): string {
  const local = run(wt, ['rev-parse', '-q', '--verify', `refs/heads/${target}^{commit}`]).status === 0
  return local ? `refs/heads/${target}` : target
}
function untrailered(wt: string, target: string, branch: string, name: string = branch): string[] {
  const r = run(wt, ['log', '--no-merges', '--format=%H %s%x1f%(trailers:key=Ankur-Crew,valueonly)%(trailers:key=Truss-Crew,valueonly)%x1f%(trailers:key=Ankur-Role,valueonly)%(trailers:key=Truss-Role,valueonly)%x1e', `HEAD..${branch}`, '--not', notTarget(wt, target)]) // ankur-allow-truss
  // fail closed: an unreadable range (an unknown target, a bad branch) is no proof that every commit carries a trailer
  if (r.status !== 0) throw refuse({ merged: false, conflicts: [], missingTrailers: [], why: `could not read the commits of ${name} that ${target} does not hold, so their trailers are unchecked: ${r.err.trim().split('\n')[0] ?? ''}` })
  return r.out.split('\x1e').map((rec) => rec.replace(/^\n/, '').split('\x1f')).filter((x) => x.length === 3)
    .filter(([, crew, role]) => String(crew).trim() === '' && String(role).trim() === '').map(([id]) => String(id))
}
// The git operation left unconcluded in a worktree, if any: a rebase (`rebase-merge` or `rebase-apply` in its git dir, checked
// first since a rebase's own picks and merges can set the heads below), a merge, a cherry-pick or a revert.
export function operationInProgress(wt: string): 'rebase' | 'merge' | 'cherry-pick' | 'revert' | undefined {
  for (const d of ['rebase-merge', 'rebase-apply']) {
    const p = run(wt, ['rev-parse', '--path-format=absolute', '--git-path', d])
    if (p.status === 0 && p.out.trim() !== '' && existsSync(p.out.trim())) return 'rebase'
  }
  const has = (ref: string): boolean => run(wt, ['rev-parse', '-q', '--verify', ref]).status === 0
  if (has('MERGE_HEAD')) return 'merge'
  if (has('CHERRY_PICK_HEAD')) return 'cherry-pick'
  if (has('REVERT_HEAD')) return 'revert'
  return undefined
}
export function cmdIntegrate(f: Flags): Obj {
  const branch = need(f, 'branch')
  const c = crewCtx(f)
  // With a merge, cherry-pick,
  // revert or rebase unconcluded in the crew worktree, integrate refuses up front, before any git merge or merge-tree, with
  // no conflicts (the paths git lists belong to that operation, not to this branch) and `inProgress` naming it.
  const inProgress = operationInProgress(c.wt)
  if (inProgress !== undefined) {
    throw refuse({ merged: false, conflicts: [], inProgress, why: `a ${inProgress} is in progress in ${c.wt}; conclude or abort it before integrating ${branch}` })
  }
  // The branch is read once: every check below and the merge itself work on this one commit, so a branch that moves between the
  // checks and the merge lands nothing that was not checked. A name that does not resolve goes on as it is and fails in the
  // trailer read below, as before.
  const resolved = run(c.wt, ['rev-parse', '--verify', '-q', '--end-of-options', `${branch}^{commit}`])
  const tip = resolved.status === 0 && resolved.out !== '' ? resolved.out : branch
  const trailers = unparsedTrailers(c.wt, c.target, tip)
  if (trailers.length > 0) throw refuse({ merged: false, conflicts: [], trailers })
  const missingTrailers = untrailered(c.wt, c.target, tip, branch)
  if (missingTrailers.length > 0) throw refuse({ merged: false, conflicts: [], missingTrailers })
  // --role R: the role the engine started this branch's member with. The engine's word decides what the branch may
  // change, never the Ankur-Role trailer its commits carry; without the flag (the project manager path) nothing here runs.
  const role = str(f, 'role')
  let keep: string[] = []
  // The test-writer branches the stage says are still waiting (--testers-pending) whose commits this branch holds and the crew
  // head lacks.
  const waitingTesters = (): string[] => {
    const at = gitOrFail(c.wt, ['rev-parse', 'HEAD'])
    return (str(f, 'testers-pending') ?? '').split(',').map((b) => b.trim()).filter((b) => {
      const t = b === '' ? '' : run(c.wt, ['rev-parse', '--verify', '-q', '--end-of-options', `${b}^{commit}`]).out
      return t !== '' && t !== tip && Number(run(c.wt, ['rev-list', '--count', t, '--not', at, tip]).out) < Number(run(c.wt, ['rev-list', '--count', t, '--not', at]).out)
    })
  }
  const merge = (): Obj => {
    // A branch whose merge would leave the crew head's tree unchanged (one the head already holds, even after a
    // rewrite split its commits) isn't merged. A conflict or a merge-tree failure falls back to the --no-ff merge below.
    const mt = run(c.wt, ['merge-tree', '--write-tree', 'HEAD', tip])
    const tree = mt !== undefined && mt.status === 0 ? mt.out.split('\n')[0]?.trim() : undefined
    if (tree !== undefined && tree !== '') {
      const now = run(c.wt, ['rev-parse', 'HEAD^{tree}'])
      if (now.status === 0 && now.out === tree) return { merged: true, contained: true, head: gitOrFail(c.wt, ['rev-parse', 'HEAD']) }
    }
    // the message names the branch, as git's own would; the merge takes the commit
    const into = run(c.wt, ['symbolic-ref', '-q', '--short', 'HEAD']).out
    const message = `Merge ${tip === branch || run(c.wt, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).status !== 0 ? branch : `branch '${branch}'`}${into === '' ? '' : ` into ${into}`}`
    if (keep.length > 0) return { ...mergeKeeping(c.wt, tip, message, keep), testsKept: keep }
    return mergeIn(c.wt, ['--no-ff', '-m', message, tip])
  }
  if (role !== undefined) {
    if (!ENGINE_ROLES.includes(role)) throw usage(`--role must be one of ${ENGINE_ROLES.join(', ')}, got ${role}`)
    // The record is read first, for every role. One that is broken, or that the branch's history has outrun, refuses the merge;
    // so does a head whose recorded files are not as recorded: nothing is merged on top of content nobody may have written.
    const rec = engineRecord(c.dir, c.slug)
    if (rec.broken !== undefined) throw refuse({ merged: false, conflicts: [], role, why: rec.broken })
    if (rec.rows.length === 0) openOlder(c)
    const guard = guardedOf(c)
    if (guard.unverifiable !== undefined) throw refuse({ merged: false, conflicts: [], role, why: guard.unverifiable })
    if (guard.touched.length > 0) {
      throw refuse({ merged: false, conflicts: [], role, touched: guard.touched, why: `files a test-writer landed are not as the engine recorded them: ${guard.touched.flatMap((t) => t.files as string[]).join(', ')}. Put each one back as recorded before any branch is merged` })
    }
    const at = gitOrFail(c.wt, ['rev-parse', 'HEAD'])
    // A test-writer's commits enter only through that test-writer's own merge. So a branch that holds commits of another
    // test-writer branch the stage says is still waiting is refused, and that branch goes first.
    const first = waitingTesters()
    if (first.length > 0) {
      throw refuse({ merged: false, conflicts: [], role, testerFirst: first, why: `${branch} holds commits of a test-writer branch the engine has not merged yet (${first.join(', ')}); the test-writer's branch is merged first, so its files are on record` })
    }
    // And a branch of another role that holds commits which call themselves a test-writer's is refused outright, with or without
    // --keep-tests. The label is the commit's own word, which grants nothing anywhere in this rule; here it can only refuse.
    // A commit of such a branch whose role label is missing, or is not one a member of another role writes, is refused too:
    // the engine cannot tell it from a test-writer's commit the branch was built on.
    const { labelled, unlabelled } = role === 'tester' ? { labelled: [], unlabelled: [] } : roleLabels(c, at, tip)
    if (unlabelled.length > 0) {
      throw refuse({ merged: false, conflicts: [], role, unlabelled, why: `the engine started the member of ${branch} as a ${role}, and its branch holds commits whose Ankur-Role trailer is missing or is not builder, writer or resolver, which the engine cannot tell from a test-writer's: ${unlabelled.join('; ')}. A test-writer's commits enter only through that test-writer's own branch. Rerun the task on a branch whose every commit ends with the member's own Ankur-Crew and Ankur-Role trailers` })
    }
    if (labelled.length > 0) {
      throw refuse({ merged: false, conflicts: [], role, testerCommits: labelled, why: `the engine started the member of ${branch} as a ${role}, and its branch holds commits a test-writer made that the engine has not merged: ${labelled.join('; ')}. A test-writer's commits enter only through that test-writer's own branch. Merge the test-writer's branch first, or rerun the task on a branch without them` })
    }
    // A test-writer branch the head already holds is merged as nothing only when the engine knows why the head holds it: its row
    // is on record (asked for again), it was there when the record began, it is the target's own history the engine took in, or
    // it is a head the engine itself made (a branch with no commit of its own). Anything else came in some other way, and what
    // the test-writer landed can no longer be told.
    const held = run(c.wt, ['merge-base', '--is-ancestor', tip, at]).status === 0
    if (role === 'tester' && held) {
      const rows = engineRecord(c.dir, c.slug).rows
      const within = (rev: string): boolean => rev !== '' && run(c.wt, ['merge-base', '--is-ancestor', tip, rev]).status === 0
      const known = rows.some((r) => (r.role === 'tester' && r.tip === tip) || (r.role === 'landed' && (r.head === tip || (r.branch === c.target && within(r.tip))))) || within((rows[0] as RoleRow).from)
      if (!known) {
        throw refuse({ merged: false, conflicts: [], role, unrecorded: tip, why: `the crew head already holds ${branch} (${tip}), and the engine never merged it: another member's branch brought in this test-writer's commits before the engine recorded them, so what the test-writer landed cannot be told. This needs the program manager` })
      }
    }
    // The same holds for a test-writer branch the head holds in part: an earlier commit of its own line is in the head, and
    // the branch has gone on since. Its own line is its first-parent line, down to the first commit the record knows (the
    // record's start, the target, a recorded test-writer tip) or the crew branch's own line, which the engine never
    // fast-forwards. What the earlier commits landed was never recorded, and a merge of the rest would not record it either.
    if (role === 'tester' && !held) {
      const rows = engineRecord(c.dir, c.slug).rows
      const knownRevs = [...new Set([(rows[0] as RoleRow).from, notTarget(c.wt, c.target), ...rows.filter((r) => r.role === 'tester' || (r.role === 'landed' && r.branch === c.target)).map((r) => r.tip)])].filter((rev) => rev !== '' && run(c.wt, ['rev-parse', '--verify', '-q', '--end-of-options', `${rev}^{commit}`]).status === 0)
      const own = run(c.wt, ['rev-list', '--first-parent', tip, '--not', ...knownRevs])
      const line = run(c.wt, ['rev-list', '--first-parent', at, '--not', (rows[0] as RoleRow).from])
      if (own.status !== 0 || line.status !== 0) throw refuse({ merged: false, conflicts: [], role, why: `could not read the commits of ${branch}, so what the crew head already holds of it is unchecked: ${(own.status !== 0 ? own : line).err.trim().split('\n')[0] ?? ''}` })
      const crewLine = new Set([(rows[0] as RoleRow).from, ...line.out.split('\n').filter((x) => x !== '')])
      const mine: string[] = []
      for (const id of own.out.split('\n').filter((x) => x !== '')) {
        if (crewLine.has(id)) break
        mine.push(id)
      }
      const inHead = mine.filter((id) => run(c.wt, ['merge-base', '--is-ancestor', id, at]).status === 0)
      if (inHead.length > 0) {
        throw refuse({ merged: false, conflicts: [], role, unrecorded: inHead[0], why: `the crew head already holds earlier commits of ${branch} (${inHead.join(', ')}), and the engine never merged them: they came in some other way before the engine recorded them, so what the test-writer landed cannot be told. This needs the program manager` })
      }
    }
    const bad = roleBreach(c, tip, role, str(f, 'tester-files') ?? '', guard)
    if (role === 'tester' && bad.length > 0) {
      throw refuse({ merged: false, conflicts: [], role, productTouched: bad, why: `the engine started the member of ${branch} as a test-writer, and its branch changes product code: ${bad.join(', ')}` })
    }
    if (bad.length > 0 && f['keep-tests'] !== true) {
      throw refuse({ merged: false, conflicts: [], role, guardedTouched: bad, why: `the engine started the member of ${branch} as a ${role}, and its branch changes files a test-writer landed: ${bad.join(', ')}` })
    }
    keep = bad
    // The row goes on record before the merge; a tester's row says how its files must read once the merge is in.
    const expect = role === 'tester' && !held ? expectOf(c, at, tip, new Map(guard.record ?? []), 'tester') : undefined
    recordRole(c, { branch, tip, role, from: at, at, ...(keep.length > 0 ? { kept: keep } : {}), ...(expect === undefined ? {} : { expect }) })
    const done = merge()
    // The merge is in (made here, already held, or concluded by a resolver before this call): a tester's row counts from here
    // on, with or without a merge commit, and the head it left is one the engine made.
    recordRole(c, { branch, tip, role: 'landed', from: at, head: gitOrFail(c.wt, ['rev-parse', 'HEAD']) })
    return done
  } else {
    // A branch merged with no role, into a crew that has a record (a member whose role is none of the above): the engine is
    // still the one that merges it, so the branch goes on record first, and a test-writer's commits may not ride in on it.
    // The record is checked first, as for a branch with a role: a tip put on record over a head the engine cannot vouch for
    // would vouch for what that head holds.
    const rec = engineRecord(c.dir, c.slug)
    if (rec.broken !== undefined) throw refuse({ merged: false, conflicts: [], why: rec.broken })
    if (rec.rows.length === 0 && f['keep-tests'] === true) throw usage('--keep-tests needs --role, or a crew with an engine record')
    if (rec.rows.length > 0) {
      const guard = guardedOf(c)
      if (guard.unverifiable !== undefined) throw refuse({ merged: false, conflicts: [], why: guard.unverifiable })
      if (guard.touched.length > 0) {
        throw refuse({ merged: false, conflicts: [], touched: guard.touched, why: `files a test-writer landed are not as the engine recorded them: ${guard.touched.flatMap((t) => t.files as string[]).join(', ')}. Put each one back as recorded before any branch is merged` })
      }
      const at = gitOrFail(c.wt, ['rev-parse', 'HEAD'])
      const first = waitingTesters()
      if (first.length > 0) {
        throw refuse({ merged: false, conflicts: [], testerFirst: first, why: `${branch} holds commits of a test-writer branch the engine has not merged yet (${first.join(', ')}); the test-writer's branch is merged first, so its files are on record` })
      }
      // Its member's role is not one the engine names, so any role its commits name is taken, but not a test-writer's and not
      // none: a commit with no role cannot be told from a test-writer's commit the branch was built on.
      const { labelled, missing } = roleLabels(c, at, tip)
      if (missing.length > 0) {
        throw refuse({ merged: false, conflicts: [], unlabelled: missing, why: `${branch} is merged with no role, and it holds commits with no Ankur-Role trailer, which the engine cannot tell from a test-writer's: ${missing.join('; ')}. Rerun the task on a branch whose every commit ends with the member's own Ankur-Crew and Ankur-Role trailers` })
      }
      if (labelled.length > 0) {
        throw refuse({ merged: false, conflicts: [], testerCommits: labelled, why: `${branch} is merged with no role, and it holds commits a test-writer made that the engine has not merged: ${labelled.join('; ')}. A test-writer's commits enter only through that test-writer's own branch. Merge the test-writer's branch first, or rerun the task on a branch without them` })
      }
      // And it changes no file a test-writer landed, as for a builder: refused, or merged without those changes.
      const bad = roleBreach(c, tip, 'other', '', guard)
      if (bad.length > 0 && f['keep-tests'] !== true) {
        throw refuse({ merged: false, conflicts: [], guardedTouched: bad, why: `${branch} is merged with no role, and it changes files a test-writer landed: ${bad.join(', ')}` })
      }
      keep = bad
      recordRole(c, { branch, tip, role: 'other', from: at, at, ...(keep.length > 0 ? { kept: keep } : {}) })
    }
  }
  return merge()
}
// The roles the engine starts a branch's member with (workflows/roles.json): a test-writer is `tester`.
const ENGINE_ROLES = ['tester', 'builder', 'writer', 'resolver']
// The engine's record of who it spawned: one row per branch `integrate --role` accepted, written before the merge so
// a merge the resolver concludes is attributed too. `from` is the crew head at that call; the first row's is where the record begins.
const ROLES_FILE = (dir: string, slug: string): string => `${CREW_STATE(dir, slug)}/roles.jsonl`
// One recorded file: its mode and blob, or null for a path that must not be there.
export type Entry = { mode: string; blob: string } | null
// A row of the engine's record. The `start` row opens it (`from`: the commit the record begins at). A tester row and a sync row
// carry `expect`: how each file their merge may speak for must read once the merge is in (`at`: the head the merge was made on).
// A `landed` row says the engine saw the merge of `tip` completed, at `head`.
export type RoleRow = { branch: string; tip: string; role: string; from: string; at?: string; head?: string; kept?: string[]; expect?: Record<string, Entry>; oldTouched?: Obj[] }
// A second mark that the crew has an engine record, kept outside the crew's state dir: with it and no readable record, the record
// was lost, and nothing may fall back to what the commits say of themselves.
const ENGINE_MARK = (dir: string, slug: string): string => `${dir}/engine/${slug}.json`
// The engine's rows for a crew, read fail-closed. `rows` is [] only for a crew that never had a record (no file, no mark): the
// project manager path, a direct crew, a crew an older engine started. `broken` says why the record cannot be used: one of the
// file and the mark is there without the other, either cannot be read, a line of the file is no valid row, or the first row does
// not begin where the mark says the record began.
export function engineRecord(dir: string, slug: string): { rows: RoleRow[]; broken?: string } {
  const bad = (why: string): { rows: RoleRow[]; broken: string } => ({ rows: [], broken: `the engine's role record of crew ${slug} ${why}` })
  let mark: unknown
  try {
    mark = JSON.parse(readFileSync(ENGINE_MARK(dir, slug), 'utf8'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return bad(`has a mark that cannot be read (${ENGINE_MARK(dir, slug)}): ${(e as Error).message}`)
    mark = undefined
  }
  let text: string
  try {
    text = readFileSync(ROLES_FILE(dir, slug), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return bad(`cannot be read: ${(e as Error).message}`)
    return mark === undefined ? { rows: [] } : bad(`is gone (${ROLES_FILE(dir, slug)}), though the engine started this crew`)
  }
  const isEntry = (e: unknown): boolean => e === null || (isObj(e) && typeof e.mode === 'string' && typeof e.blob === 'string')
  const rows: RoleRow[] = []
  for (const l of text.split('\n')) {
    if (l.trim() === '') continue
    let v: unknown
    try {
      v = JSON.parse(l)
    } catch {
      v = undefined
    }
    if (!isObj(v) || typeof v.tip !== 'string' || typeof v.role !== 'string' || typeof v.from !== 'string' || (v.expect !== undefined && !(isObj(v.expect) && Object.values(v.expect).every(isEntry)))) {
      return bad(`holds a line that is no valid row (${ROLES_FILE(dir, slug)})`)
    }
    rows.push({ branch: String(v.branch), tip: v.tip, role: v.role, from: v.from, ...(typeof v.at === 'string' ? { at: v.at } : {}), ...(typeof v.head === 'string' ? { head: v.head } : {}), ...(Array.isArray(v.kept) ? { kept: v.kept.map(String) } : {}), ...(v.expect !== undefined ? { expect: v.expect as Record<string, Entry> } : {}), ...(Array.isArray(v.oldTouched) ? { oldTouched: v.oldTouched.filter(isObj) } : {}) })
  }
  if (rows.length === 0) return bad(`holds no valid row (${ROLES_FILE(dir, slug)})`)
  if (!isObj(mark) || typeof mark.from !== 'string') return bad(`has no readable mark (${ENGINE_MARK(dir, slug)})`)
  if (mark.from !== (rows[0] as RoleRow).from) return bad(`does not begin where its mark says it began (${mark.from})`)
  return { rows }
}
// Whether the engine has (or had) a record of this crew: finish asks, to know which crews need the engine's gates.
export const engineBuilt = (dir: string, slug: string): boolean => {
  const r = engineRecord(dir, slug)
  return r.rows.length > 0 || r.broken !== undefined
}
// Opens the record of a crew: the mark and a first row that say the record begins at `from`. factory start does it for every
// crew it starts, before any member runs, with `from` the crew's base, so nothing in the crew is ever left to the trailer rule.
// Whatever an earlier run of the same slug left (rows, a red proof) is dropped. `first` is only for a crew an older engine
// started (openOlder).
export function openEngineRecord(dir: string, slug: string, from: string, first: { expect?: Record<string, Entry>; oldTouched?: Obj[] } = {}): void {
  for (const old of [ROLES_FILE(dir, slug), ENGINE_MARK(dir, slug), RED_PROOF_FILE(dir, slug)]) rmSync(old, { force: true })
  mkdirSync(path.dirname(ENGINE_MARK(dir, slug)), { recursive: true })
  mkdirSync(CREW_STATE(dir, slug), { recursive: true })
  writeFileSync(ENGINE_MARK(dir, slug), JSON.stringify({ since: new Date().toISOString(), from }) + '\n')
  writeFileSync(ROLES_FILE(dir, slug), JSON.stringify({ ts: new Date().toISOString(), branch: '', tip: '', role: 'start', from, ...first }) + '\n')
}
// A crew with no mark is one an older engine started. Its record begins at the head it has when the engine first merges a branch
// under a role: the test files the trailer rule guards there are recorded as they are, and what that rule already reports as
// touched stays reported. From then on the crew is under the one rule below.
function openOlder(c: GuardCtx): void {
  const old = byTrailers(c, 'HEAD')
  const at = entriesAt(c.wt, 'HEAD', old.tests)
  openEngineRecord(c.dir, c.slug, gitOrFail(c.wt, ['rev-parse', 'HEAD']), { expect: Object.fromEntries(old.tests.map((t) => [t, at.get(t) ?? null])), ...(old.touched.length > 0 ? { oldTouched: old.touched } : {}) })
}
// Appends one row. A broken record is never written to. A row already there is not added twice; a merge given up and asked for
// again on a later head adds a row, and the later row speaks for its files.
function recordRole(c: { dir: string; slug: string }, row: RoleRow): void {
  const rec = engineRecord(c.dir, c.slug)
  if (rec.broken !== undefined) throw refuse({ merged: false, conflicts: [], role: row.role, why: rec.broken })
  if (rec.rows.length === 0) throw usage(`crew ${c.slug} has no engine record to add a row to`)
  if (rec.rows.some((r) => r.tip === row.tip && r.role === row.role && (r.kept ?? []).join('\n') === (row.kept ?? []).join('\n') && (row.expect === undefined || JSON.stringify(r.expect) === JSON.stringify(row.expect)))) return
  appendFileSync(ROLES_FILE(c.dir, c.slug), JSON.stringify({ ts: new Date().toISOString(), ...row, from: (rec.rows[0] as RoleRow).from }) + '\n')
}
const sameEntry = (a: Entry, b: Entry): boolean => (a === null || b === null ? a === b : a.mode === b.mode && a.blob === b.blob)
// The mode and blob of each of `paths` at a commit or a tree. A path that is not there, or that is a directory, is left out.
function entriesAt(wt: string, rev: string, paths: string[]): Map<string, Entry> {
  const out = new Map<string, Entry>()
  for (let i = 0; i < paths.length; i += 200) {
    for (const line of gitOrFail(wt, ['ls-tree', '-z', rev, '--', ...paths.slice(i, i + 200)]).split('\0')) {
      const tab = line.indexOf('\t')
      if (tab < 0) continue
      const [mode = '', type = '', blob = ''] = line.slice(0, tab).trim().split(' ')
      if (type !== 'tree' && paths.includes(line.slice(tab + 1))) out.set(line.slice(tab + 1), { mode, blob })
    }
  }
  return out
}
// What git itself makes of merging two commits: the tree, and the files it could not merge. undefined when it cannot say.
function autoMerge(wt: string, p1: string, p2: string): { tree: string; conflicted: Set<string> } | undefined {
  const r = run(wt, ['-c', 'core.quotepath=off', 'merge-tree', '--write-tree', '--name-only', '--no-messages', p1, p2])
  const [tree = '', ...files] = r.out.split('\n').map((l) => l.trim()).filter(Boolean)
  return (r.status === 0 || r.status === 1) && /^[0-9a-f]{40,64}$/.test(tree) ? { tree, conflicted: new Set(files.map(gitPath)) } : undefined
}
// How the files a merge may speak for must read once `tip` is merged into `at`, a head whose recorded files are all in order.
// A tester's merge speaks for every path its branch changed: git's own merge of the two commits for that path, mode and blob;
// where git cannot merge the path by itself, a path already on record keeps its record (so the resolution must leave it as it
// was), a new test file must read as the tester's branch has it, and any other new file stays off the record (the resolver
// joins it; the proof does not use it). A merge of the target speaks only for paths already on record
// that the target changed, and only where git's own merge gives exactly the target's file: content of the target, not a mix.
function expectOf(c: GuardCtx, at: string, tip: string, record: Map<string, Entry>, role: 'tester' | 'sync'): Record<string, Entry> {
  const base = run(c.wt, ['merge-base', at, tip]).out
  if (base === '') return {}
  const changed = gitOrFail(c.wt, ['diff', '--name-only', '--no-renames', '-z', base, tip]).split('\0').filter(Boolean)
  const auto = autoMerge(c.wt, at, tip)
  // a tester's merge also speaks for what the merge itself moves (a path git carries along a rename on the other side)
  const moved = role === 'tester' && auto !== undefined ? gitOrFail(c.wt, ['diff', '--name-only', '--no-renames', '-z', at, auto.tree]).split('\0').filter(Boolean) : []
  const paths = role === 'tester' ? [...new Set([...changed, ...moved])] : changed.filter((p) => record.has(p))
  if (paths.length === 0) return {}
  const isTest = testFileRule(c.repo)
  const merged = auto === undefined ? new Map<string, Entry>() : entriesAt(c.wt, auto.tree, paths)
  const theirs = entriesAt(c.wt, tip, paths)
  const out: Record<string, Entry> = {}
  for (const p of paths) {
    const clean = auto !== undefined && !auto.conflicted.has(p)
    if (role === 'tester') {
      if (clean) out[p] = merged.get(p) ?? null
      else if (!record.has(p) && isTest(p)) out[p] = theirs.get(p) ?? null
    } else if (clean && sameEntry(merged.get(p) ?? null, theirs.get(p) ?? null)) out[p] = theirs.get(p) ?? null
  }
  return out
}
// The commits of a branch that the crew head and the target lack, `<sha> <subject>` each: those whose own Ankur-Role
// trailer says test-writer (a merge commit included), and those whose role is not one a member of another role writes
// (builder, writer, resolver), a commit with no role among them. A merge commit with no role at all is git's own and is
// passed over. Read only to refuse a branch of another role (cmdIntegrate), so a record that does not read as expected
// counts as no known role. `missing` is the part of `unlabelled` with no role at all.
const OTHER_ROLE_LABELS = ['builder', 'writer', 'resolver']
const TESTER_LABELS = ['test-writer', 'tester']
function roleLabels(c: { wt: string; target: string }, at: string, tip: string): { labelled: string[]; unlabelled: string[]; missing: string[] } {
  const r = run(c.wt, ['log', '--format=%H%x1f%P%x1f%(trailers:key=Ankur-Role,valueonly,separator=%x2C)%x2C%(trailers:key=Truss-Role,valueonly,separator=%x2C)%x1f%s%x1e', tip, '--not', at, notTarget(c.wt, c.target)]) // ankur-allow-truss
  if (r.status !== 0) throw refuse({ merged: false, conflicts: [], why: `could not read the commits of ${tip} the crew head does not hold: ${r.err.trim().split('\n')[0] ?? ''}` })
  const labelled: string[] = []
  const unlabelled: string[] = []
  const missing: string[] = []
  for (const rec of r.out.split('\x1e').map((x) => x.replace(/^\n/, '')).filter((x) => x !== '')) {
    const x = rec.split('\x1f')
    const name = `${x[0] ?? ''} ${x.slice(3).join(' ')}`.trim()
    const whole = x.length >= 4 && /^[0-9a-f]{40,64}$/.test(String(x[0]))
    const roles = whole ? String(x[2]).split(',').map((v) => v.trim().toLowerCase()).filter((v) => v !== '') : []
    const merge = whole && String(x[1]).trim().split(/\s+/).length > 1
    if (roles.some((v) => TESTER_LABELS.includes(v))) labelled.push(name)
    else if (merge && roles.length === 0) continue
    else if (roles.length === 0) (unlabelled.push(name), missing.push(name))
    else if (!roles.every((v) => OTHER_ROLE_LABELS.includes(v))) unlabelled.push(name)
  }
  return { labelled, unlabelled, missing }
}
// Takes the target into the crew branch (factory sync, a resume). For a crew with a record whose files are in order, the merge is
// put on record first, so the target's own changes to recorded files move the record with them.
export function syncTarget(c: GuardCtx): Obj {
  const rec = engineRecord(c.dir, c.slug)
  if (rec.broken === undefined && rec.rows.length > 0) {
    const g = guardedOf(c)
    const tip = run(c.wt, ['rev-parse', '--verify', '-q', '--end-of-options', `${c.target}^{commit}`]).out
    if (g.unverifiable === undefined && g.touched.length === 0 && tip !== '') {
      const at = gitOrFail(c.wt, ['rev-parse', 'HEAD'])
      const expect = expectOf(c, at, tip, new Map(g.record ?? []), 'sync')
      if (Object.keys(expect).length > 0) recordRole(c, { branch: c.target, tip, role: 'sync', from: at, at, expect })
    }
    const done = mergeIn(c.wt, [c.target])
    // the merge is in (now, or concluded by a resolver before this call): the row counts from here on
    if (tip !== '') recordRole(c, { branch: c.target, tip, role: 'landed', from: '', head: gitOrFail(c.wt, ['rev-parse', 'HEAD']) })
    return done
  }
  return mergeIn(c.wt, [c.target])
}
// The one notion of a test file every rule here shares (the guard, the role check at integrate, the red proof's file list):
// isTestPath, or a `testGlobs` glob of the repo's .claude/ankur.json.
function testFileRule(repo: string): (p: string) => boolean {
  const globs = testGlobsOf(repo)
  return (p: string): boolean => isTestPath(p) || globs.some((g) => path.matchesGlob(p, g))
}
// The `testGlobs` of .claude/ankur.json: the project's own names for its test files, beside isTestPath's.
function testGlobsOf(repo: string): string[] {
  try {
    const g = configOf(repo).testGlobs
    return Array.isArray(g) ? g.filter((x: unknown): x is string => typeof x === 'string' && x !== '') : []
  } catch {
    return []
  }
}
// Product code, for the engine's role rule: a file with a code extension that is no test and no doc and not under .claude/, the
// notion sourceChangesOf (check.ts) has of a source file. A manifest, a config in JSON or YAML and a doc are not product code.
const CODE_EXT = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|kts|rb|php|cs|c|cc|cpp|h|hpp|swift|scala|vue|svelte|sh|sql)$/
// A path as git prints it on a line of its own: one with a quote, a backslash or a control character comes in double quotes with C
// escapes, even under core.quotepath=off. Read as it stands, `"src/a\"b.ts"` has no code extension and matches no recorded file.
const ESCAPES: Record<string, string> = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' }
export const gitPath = (s: string): string =>
  s.length > 1 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1).replace(/\\([0-7]{3}|.)/g, (_, e: string) => (e.length === 3 ? String.fromCharCode(parseInt(e, 8)) : ESCAPES[e] ?? e)) : s
// `git diff --name-status -M a b` as entries: the status (R keeps its score), the old path and the new one.
function changesOf(wt: string, a: string, b: string): { st: string; from: string; to: string }[] {
  return gitOrFail(wt, ['-c', 'core.quotepath=off', 'diff', '--name-status', '-M', a, b]).split('\n').filter((l) => l.trim() !== '').map((l) => {
    const [st = '', p1 = '', p2 = ''] = l.split('\t').map(gitPath)
    return { st, from: p1, to: st.startsWith('R') || st.startsWith('C') ? p2 : p1 }
  })
}
// What a branch changes (from where it left the crew branch to its tip) that its engine role may not: for a tester, product code
// outside its task's files (`--tester-files`, comma separated paths or globs); for any other role, a recorded file, by any change
// (an edit, a delete, a rename from or onto it, a mode change). Sorted, each path once; [] when the branch keeps to its role.
function roleBreach(c: { repo: string; wt: string }, tip: string, role: string, testerFiles: string, guard: Guard): string[] {
  const entries = changesOf(c.wt, gitOrFail(c.wt, ['merge-base', 'HEAD', tip]), tip)
  const paths = [...new Set(entries.flatMap((e) => (e.st.startsWith('R') ? [e.from, e.to] : [e.to])))].sort()
  if (role === 'tester') {
    const isTest = testFileRule(c.repo)
    const own = testerFiles.split(',').map((g) => g.trim()).filter(Boolean)
    return paths.filter((p) => CODE_EXT.test(p) && (p.includes('\\') || !isTest(p)) && !/^(docs?|\.claude)\//.test(p) && !own.some((g) => owned(p, g)))
  }
  const recorded = new Set(guard.tests)
  return paths.filter((p) => recorded.has(p))
}
// `integrate --keep-tests`: merges the branch but keeps the crew's own version of each file in `keep` (the guarded test files the
// branch changed), so a builder's change to a test-writer's file never lands. A file the crew head does not hold is left out.
// A conflict in another file stays in progress for the resolver, with the kept files already put back.
function mergeKeeping(wt: string, branch: string, message: string, keep: string[]): Obj {
  const m = run(wt, ['-c', 'rerere.enabled=false', 'merge', '--no-ff', '--no-commit', '-m', message, branch])
  if (run(wt, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status !== 0) {
    if (m.status !== 0) throw usage(`git merge --no-ff ${branch} failed: ${m.err || m.out}`)
    return { merged: true, head: gitOrFail(wt, ['rev-parse', 'HEAD']) }
  }
  for (const p of keep) {
    if (run(wt, ['cat-file', '-e', `HEAD:${p}`]).status === 0) gitOrFail(wt, ['checkout', 'HEAD', '--', p])
    // git removes it, from the index and the worktree: git goes through no symlinked directory, which a plain unlink would
    else run(wt, ['rm', '-f', '-q', '--', p])
  }
  const conflicts = run(wt, ['diff', '--name-only', '--diff-filter=U']).out.split('\n').filter(Boolean)
  if (conflicts.length > 0) {
    if (concludeFrontmatterMerge(wt).concluded) return { merged: true, head: gitOrFail(wt, ['rev-parse', 'HEAD']), frontmatterResolved: true }
    throw refuse({ merged: false, conflicts })
  }
  gitOrFail(wt, ['-c', 'rerere.enabled=false', 'commit', '--no-edit', '--no-verify'])
  return { merged: true, head: gitOrFail(wt, ['rev-parse', 'HEAD']) }
}
// `member-checkout --dir D --repo R --slug S --label L`: the checkout a member of crew S works in when the crew's code is in
// another repo of the workspace, where a Claude Code worktree (which forks from the session checkout) can't go. It is
// <crew repo>/.claude/worktrees/<crew branch>--<L> on a branch of that name, made from the crew branch; one already there is reused
// and gets the crew branch merged in. finish's merge removes it once its branch is in the crew branch, as for any member worktree.
export function cmdMemberCheckout(f: Flags, platform: NodeJS.Platform = process.platform): Obj {
  const dir = dirOf(f)
  const slug = need(f, 'slug')
  const label = need(f, 'label')
  if (safeName(label) !== label || label.includes('--')) throw usage(`bad --label: ${label}`)
  const repo = crewRepoOf(dir, repoOf(f), slug).repo
  const crewBr = crewBranch(repo, slug)
  if (run(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${crewBr}`]).status !== 0) throw refuse({ ok: false, slug, why: `no crew branch ${crewBr} in ${repo}: start the crew first` })
  const branch = `${crewBr}--${label}`
  const wt = `${repo}/.claude/worktrees/${branch}`
  excludeScratch(repo)
  const listed = run(repo, ['worktree', 'list', '--porcelain']).out.split('\n\n').find((b) => b.split('\n').some((l) => l === `branch refs/heads/${branch}`))
  if (listed !== undefined) {
    const at = (listed.split('\n').find((l) => l.startsWith('worktree ')) ?? '').slice('worktree '.length)
    if (path.resolve(at) !== path.resolve(wt) && !(existsSync(at) && existsSync(wt) && statSync(at).ino === statSync(wt).ino)) throw refuse({ ok: false, slug, why: `branch ${branch} is checked out at ${at}, not ${wt}` })
    if (!existsSync(wt)) throw refuse({ ok: false, slug, why: `the checkout ${wt} is registered but gone: run git -C ${repo} worktree prune` })
    // an earlier member left changes it never committed: whose they are is unknown, so the checkout is not handed on
    const dirty = run(wt, ['status', '--porcelain', '--untracked-files=no']).out.split('\n').filter(Boolean)
    if (dirty.length > 0) throw refuse({ ok: false, slug, why: `the checkout ${wt} has uncommitted changes`, dirty: dirty.slice(0, 20) })
    const m = run(wt, ['-c', 'rerere.enabled=false', 'merge', '--no-edit', crewBr])
    if (m.status !== 0) {
      const conflicts = run(wt, ['diff', '--name-only', '--diff-filter=U']).out.split('\n').filter(Boolean)
      run(wt, ['merge', '--abort'])
      throw refuse({ ok: false, slug, why: `merging ${crewBr} into ${branch} failed`, conflicts })
    }
    return { ok: true, path: wt, branch, crewBranch: crewBr, repo, reused: true, head: gitOrFail(wt, ['rev-parse', 'HEAD']) }
  }
  if (existsSync(wt)) throw refuse({ ok: false, slug, why: `${wt} exists but is no checkout of ${branch}` })
  const hasBranch = run(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).status === 0
  const add = run(repo, hasBranch ? ['worktree', 'add', wt, branch] : ['worktree', 'add', '-b', branch, wt, crewBr])
  if (add.status !== 0) throw refuse({ ok: false, slug, why: `git worktree add failed: ${add.err || add.out}` })
  if (hasBranch) {
    const m = run(wt, ['-c', 'rerere.enabled=false', 'merge', '--no-edit', crewBr])
    if (m.status !== 0) {
      run(wt, ['merge', '--abort'])
      throw refuse({ ok: false, slug, why: `merging ${crewBr} into ${branch} failed` })
    }
  }
  // the crew repo's own worktree setup (.claude/worktree-setup.*), as on a crew worktree. A failure takes the new checkout away again
  // (and its branch, when this call made it), so the next member-checkout makes it afresh and runs the setup again.
  const setup = runWorktreeSetup({ repo, wt, name: branch, log: `${CREW_STATE(dir, slug)}/worktree-setup-${label}.log`, platform })
  if (setup !== undefined && !setup.ok) {
    removeWorktree(repo, wt, { force: true })
    releaseSlot(repo, wt, platform)
    if (!hasBranch) run(repo, ['branch', '-D', branch])
    appendDecision(dir, `crew ${slug}: member checkout ${branch} not made, ${setupFailure(setup, wt)} | the next member-checkout runs it again`)
    throw refuse({ ok: false, slug, why: `${setupFailure(setup, wt)}. The checkout was removed; fix the script or what it needs, then run member-checkout again. The output ends:\n${setup.output}`, exit: setup.exit, output: setup.output, log: setup.log })
  }
  return { ok: true, path: wt, branch, crewBranch: crewBr, repo, reused: hasBranch, head: gitOrFail(wt, ['rev-parse', 'HEAD']), ...(setup !== undefined ? { setup: { slot: setup.slot, portBase: setup.portBase } } : {}) }
}

// Sets a crew merged when ankur-<slug> is an ancestor of the target; refuses and changes nothing otherwise.
export function cmdMarkMerged(f: Flags): Obj {
  const dir = dirOf(f)
  const slug = need(f, 'slug')
  const repo = crewRepoOf(dir, repoOf(f), slug).repo
  const plan = loadPlan(dir)
  const crew = plan.crews.find((x: Obj) => isObj(x) && x.slug === slug)
  if (crew === undefined) throw usage(`no crew ${slug} in the plan`)
  const target = settingsOf(repo, dir).target
  const br = crewBranch(repo, slug)
  const r = run(repo, ['merge-base', '--is-ancestor', br, target])
  if (r.status !== 0) throw refuse({ ok: false, slug, merged: false, why: `${br} is not an ancestor of ${target}` })
  // A raw merge cannot be recorded as merged. The same two comparisons as a merge: the crew head against its fork from the target's
  // pre-merge tip, and what landed against that tip. Both from commits; the reflog only says which commit the tip was.
  const crewHead = gateGit(repo, ['rev-parse', '--verify', `refs/heads/${br}^{commit}`]).out
  const pre = preMergeOf(repo, target, crewHead)
  const fork = pre.old === undefined ? undefined : gateGit(repo, ['merge-base', pre.old, crewHead]).out
  const nextStep = `Next step: this check could not separate the crew's change from the client's. Once the client has confirmed the config change is theirs, the existing recovery is a hand edit of this crew's "status" to "merged" in plan.json.`
  const landedWhy = (old: string, landed: string): string | undefined => {
    const why = knowledgeConfigRefusal(repo, old, landed)
    return why === undefined ? undefined : `${why}. ${nextStep}`
  }
  const cfgWhy = pre.old === undefined || pre.landed === undefined
    ? `knowledge config gate: could not verify .claude/ankur.json, so the merge is not recorded: ${pre.why}. ${nextStep}`
    : fork === undefined || fork === ''
      ? `knowledge config gate: ${br} has no fork point with the pre-merge tip of ${target}`
      : (knowledgeConfigRefusal(repo, fork, crewHead) ?? landedWhy(pre.old, pre.landed))
  if (cfgWhy !== undefined) throw refuse({ ok: false, slug, merged: false, why: cfgWhy })
  const marked = patchPlan(dir, (p) => { const e = p.crews.find((x: Obj) => isObj(x) && x.slug === slug); if (e !== undefined) e.status = 'merged' })
  appendDecision(dir, `${slug} marked merged | ${br} is an ancestor of ${target}`)
  closeIfRunEnded(repo, dir, marked)
  // the crew's member checkouts (a crew in another repo of the workspace) go with it, as on a land; a failure never undoes the mark
  let leftCheckouts: { path: string; branch: string; why: string }[] = []
  try {
    leftCheckouts = retireCheckouts({ dir, repo, target, mainTop: worktreesOf(repo)[0]?.path ?? repo }, br, { crew: slug, run: 'mark-merged', why: 'merged' })
  } catch (e) {
    appendDecision(dir, `${slug} member checkouts not retired | ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`)
  }
  return { ok: true, slug, status: 'merged', ...(leftCheckouts.length > 0 ? { leftCheckouts } : {}) }
}
// Adds one glob to a crew's owns in plan.json under the plan lock, so the PM never hand-edits the plan, and logs a decision line.
// Another crew may own the same files: the crews merge in turn.
export function cmdOwnsExtend(f: Flags): Obj {
  const dir = dirOf(f)
  const slug = need(f, 'slug')
  const glob = need(f, 'glob')
  const reason = need(f, 'reason').replace(/\s+/g, ' ').trim()
  const done = withLock(dir, 'plan', (): Obj => {
    const plan = loadPlan(dir)
    const crew = plan.crews.find((x: Obj) => isObj(x) && x.slug === slug)
    if (crew === undefined) throw usage(`no crew ${slug} in the plan`)
    const owns: string[] = Array.isArray(crew.owns) ? crew.owns.filter((g: unknown) => typeof g === 'string') : []
    if (!owns.includes(glob)) owns.push(glob)
    crew.owns = owns
    savePlan(dir, plan)
    return { ok: true, slug, glob, owns }
  })
  appendDecision(dir, `${slug} owns extended by ${glob.replace(/\s+/g, ' ').replace(/\|/g, '/').trim()} | ${reason}`)
  return done
}
// path.matchesGlob's `**` skips dot segments; an owned `**` covers them. `file` comes from git, which
// separates with `/` on every system: a backslash is part of a name, so `src\evil.ts` is a file in the root and under no `src/**`.
function owned(file: string, g: string): boolean {
  if (file.includes('\\')) return false
  g = g.replace(/\\/g, '/')
  if (g.endsWith('/')) g += '**' // a bare directory entry means dir/**
  if (path.matchesGlob(file, g)) return true
  const i = g.indexOf('**')
  if (i === -1) return false
  const head = g.slice(0, i)
  if (!head.endsWith('/') && head !== '') return false
  const tail = g.slice(i + 2)
  if (tail === '' || tail === '/') return file.startsWith(head) && file.length > head.length
  // `**/rest`: any depth under head, then rest matched on the remaining segments
  const rest = tail.replace(/^\//, '')
  const under = file.slice(head.length)
  if (!file.startsWith(head)) return false
  const segs = under.split('/')
  for (let k = 0; k < segs.length; k++) if (path.matchesGlob(segs.slice(k).join('/'), rest)) return true
  return false
}
// The crew's changed files outside its owns, computed the way owns-check does and writing nothing: `outside` is what the check
// refuses (or auto-joins), `exempt` the doc files the exemption let through.
export function ownsOutside(c: { dir: string; repo: string; slug: string; wt: string; target: string }): { outside: string[]; exempt: string[] } {
  const crew = loadPlan(c.dir).crews.find((x: Obj) => isObj(x) && x.slug === c.slug)
  if (crew === undefined) throw usage(`no crew ${c.slug} in the plan`)
  const owns: string[] = Array.isArray(crew.owns) ? crew.owns.filter((g: unknown) => typeof g === 'string') : []
  const files = gitOrFail(c.wt, ['-c', 'core.quotepath=off', 'diff', '--no-renames', '--name-only', `${baseOf(c.wt, c.target)}...HEAD`]).split('\n').filter(Boolean).map(gitPath)
  const allowed = knowledgeDocs(c)
  const outside = files.filter((file) => !owns.some((g) => owned(file, g)) && !allowed.has(file))
  // the files the exemption let through: changed, outside the crew's owns, and exempt (sorted, so the report is stable)
  const exempt = files.filter((file) => !owns.some((g) => owned(file, g)) && allowed.has(file)).sort()
  return { outside, exempt }
}
export function cmdOwnsCheck(f: Flags): Obj {
  const c = crewCtx(f)
  const { outside, exempt } = ownsOutside(c)
  if (outside.length === 0) return { ok: true, exempt } // `joined` is reported only when the check joined a file
  // The auto-join. Ordering, kept minimal: the join runs only after `outside` is computed and only when EVERY file in it can join,
  // so a check that would refuse for any other file (a product file, a modified file, a file another crew owns) refuses
  // exactly as before and changes nothing in plan.json. A file joins when the crew diff adds it (absent at the base), isTestPath
  // or a `testGlobs` glob calls it a test, no other crew's owns covers it, and its name holds no glob character (the join adds the
  // file name as an owns glob, which such a name would not match literally). The write is cmdOwnsExtend's: plan lock, added once.
  const added = new Set(gitOrFail(c.wt, ['-c', 'core.quotepath=off', 'diff', '--no-renames', '--diff-filter=A', '--name-only', `${baseOf(c.wt, c.target)}...HEAD`]).split('\n').filter(Boolean).map(gitPath))
  let globs: string[] = []
  try {
    const g = configOf(c.repo).testGlobs
    globs = Array.isArray(g) ? g.filter((x: unknown): x is string => typeof x === 'string' && x !== '') : []
  } catch {
    globs = []
  }
  const others = loadPlan(c.dir).crews.filter((x: Obj) => isObj(x) && x.slug !== c.slug)
    .flatMap((x: Obj) => Array.isArray(x.owns) ? x.owns.filter((g: unknown): g is string => typeof g === 'string') : [])
  const joinable = (file: string): boolean =>
    added.has(file) && !/[*?[\]{}()!\\]/.test(file) && (isTestPath(file) || globs.some((g) => path.matchesGlob(file, g))) && !others.some((g) => owned(file, g))
  if (!outside.every(joinable)) throw refuse({ ok: false, outside, exempt })
  for (const file of outside) cmdOwnsExtend({ dir: c.dir, slug: c.slug, glob: file, reason: 'joined: a new test file the crew added that no crew owns' })
  return { ok: true, exempt, joined: [...outside].sort() }
}

// The doc files any crew commit may change outside the crew's owns. Each crew owns the
// docs of its own work, so a builder updates them in the same change as the code, every round; the knowledge commit is a backstop,
// not the only doc writer. A file is exempt only when ALL hold: it changed in a non-merge commit of the crew; it is a .md file;
// its YAML frontmatter is unchanged (tools, model and descriptions are never a crew's to edit; a knowledge doc's `verified` and
// `sources` excepted); and either it is a free doc (the feature map, featureMap, default docs/features.md; the architecture doc;
// a file under the ADR directory or the knowledge dir; never another .md, a README or a changelog), or it is a
// prompt file (skills/**/SKILL.md, .claude/skills/**, agents/*.md and .claude/agents/*.md, the rules dir, the agents index, the
// product-decisions file) that only the crew's knowledge commit changed and that is no judge (an agent whose name says QC,
// checking, review, judge or product owner). The crew's own fragment (`<doc>.d/<slug>.md`, `<rulesDir>.d/<area>/<slug>.md`) of such a
// prompt doc passes whichever crew commit wrote it, under the same frontmatter rule. A learned item's target widens nothing. A code file is never exempt.
function knowledgeDocs(c: { dir: string; repo: string; slug: string; wt: string; target: string }): Set<string> {
  const base = baseOf(c.wt, c.target)
  const out = gitOrFail(c.wt, ['-c', 'core.quotepath=off', 'log', '--no-merges', '--no-renames', '--name-only', '--format=%x00%H', `${base}..HEAD`])
  const knowledge = new Set(knowledgeShas(c.dir, c.slug))
  const byCrew = new Set<string>()
  // the files some commit other than the crew's knowledge commit changed
  const byMember = new Set<string>()
  for (const chunk of out.split('\0').slice(1)) {
    const [sha = '', ...files] = chunk.split('\n')
    for (const file of files.map((l) => l.trim()).filter(Boolean)) {
      byCrew.add(file)
      if (!knowledge.has(sha.trim())) byMember.add(file)
    }
  }
  const arch = repoPathOf(configOf(c.repo).architecture) ?? 'docs/architecture.md'
  const keys = docKeysOf(c.repo)
  const featureMap = keys.featureMap ?? 'docs/features.md'
  const adrDir = keys.adrDir ?? 'docs/adr'
  const kc = knowledgeCfgOf(c.repo)
  // Every exempt file keeps its YAML frontmatter, except a knowledge doc's `verified` stamp and `sources` list, which
  // knowledge-lint checks and a builder keeps true with its doc change (an indented line under `sources:` belongs to it)
  // 0.32.0 hotfix: a rule fragment (`<rulesDir>.d/<rule>/<crew>.md`) likewise, since the knowledge step writes a rule's `verified`
  // and `sources` there, never into the rule file; stitchDoc merges them into the rule's frontmatter. A frontmatter left with only
  // its fences counts as none, so a new fragment holding only those keys is kept.
  const kept = (file: string, text: string): string => {
    const fm = frontmatter(text)
    const frag = fragOf(file)
    if (!file.startsWith(`${kc.knowledgeDir}/`) && !(frag !== undefined && frag.startsWith(`${kc.rulesDir}/`))) return fm
    return withoutBookkeeping(fm)
  }
  const contentAt = (rev: string, file: string): string => {
    const r = run(c.wt, ['show', `${rev}:${file}`])
    return r.status === 0 ? r.out : ''
  }
  const frontmatterKept = (file: string): boolean => kept(file, contentAt(base, file)) === kept(file, contentAt('HEAD', file))
  // a base rule file (under rulesDir itself, not a fragment): a change of only its `verified` and `sources` keys is bookkeeping, not
  // rule text, whoever committed it; the body and every other frontmatter key must be unchanged
  const bookkeepingOnly = (file: string): boolean => ruleBookkeepingOnly(c.wt, base, 'HEAD', file, kc.rulesDir)
  const regularFile = (file: string): boolean => {
    const mode = run(c.wt, ['ls-tree', 'HEAD', '--', file])
    return mode.status === 0 && mode.out.startsWith('100644 ')
  }
  const ownStamp = (file: string): boolean => ownStampFragment(file, contentAt('HEAD', file), kc.rulesDir, c.slug) && regularFile(file)
  const name = (file: string): string => file.split('/').pop() ?? ''
  // free docs: any member may change them with its code, every round
  // (only these: a README, a changelog or any other .md is a crew's to change only when its owns name it)
  // a doc fragment (`docs/features.d/<crew>.md`, `<rulesDir>.d/<area>/<crew>.md`) has the standing of the doc it stitches into
  const fragOf = (file: string): string | undefined => docOfFragment(file, kc.rulesDir)
  const isFreeDoc = (file: string): boolean =>
    file === featureMap || file === arch || file.startsWith(`${adrDir}/`) || file.startsWith(`${kc.knowledgeDir}/`) ||
    fragOf(file) === featureMap || fragOf(file) === arch
  // skills, agents and personas, the rules dir, the agents index and the product-decisions file: prompts other agents run on,
  // so only the crew's knowledge commit may change them outside its owns
  const isPromptDoc = (file: string): boolean =>
    /(^|\/)skills\/(.+\/)?SKILL\.md$/.test(file) || /^\.claude\/skills\//.test(file) || /(^|\/)agents\/[^/]+\.md$/.test(file) ||
    file.startsWith(`${kc.rulesDir}/`) || file === kc.agentsIndex || file === kc.productDecisions
  const isPrompt = (file: string): boolean => isPromptDoc(file) || (fragOf(file) !== undefined && isPromptDoc(fragOf(file) as string))
  // an agent or persona that judges (QC, checking, review, product owner): never a crew's to edit, even in its knowledge commit
  const isJudge = (file: string): boolean => /(^|\/)agents\/[^/]+\.md$/.test(file) && /qc|check|review|judge|product-owner/i.test(name(file))
  const ownFragment = (file: string): boolean => {
    const doc = fragOf(file)
    // a rules fragment is exactly `<rulesDir>.d/<area>/<slug>.md`: one area segment, so a deeper path names no rule
    if (file.startsWith(`${kc.rulesDir}.d/`) && file.slice(kc.rulesDir.length + 3).split('/').length !== 2) return false
    return doc !== undefined && name(file) === `${c.slug}.md` && isPromptDoc(doc) && !isJudge(doc)
  }
  const isDoc = (file: string): boolean => {
    if (!file.toLowerCase().endsWith('.md')) return false
    if (bookkeepingOnly(file)) return true
    // the crew's own stamp fragment, whichever crew commit wrote it (a regular file, never a symlink)
    if (ownStamp(file)) return true
    // the crew's own fragment (`<doc>.d/<slug>.md`, `<rulesDir>.d/<area>/<slug>.md`) of a prompt doc that is no judge's file,
    // whichever crew commit wrote it: a fragment is stitched into its doc, never read as a prompt itself. The frontmatter rule applies.
    if (ownFragment(file) && regularFile(file) && frontmatterKept(file)) return true
    const allowed = isPrompt(file) ? !isJudge(file) && !byMember.has(file) : isFreeDoc(file)
    return allowed && frontmatterKept(file)
  }
  return new Set([...byCrew].filter(isDoc))
}

// Guarded = every file a `Ankur-Role: test-writer` commit in <base>..HEAD touched that isTestPath accepts (a product file under
// that label is no tester file: tests-check reports it as `mislabelled`, a warning, and guards nothing), plus every existing path
// the acceptanceTest names that is a test file by name (isTestPath). Lists every builder or resolver commit there that touched
// one, the check of agents/qc-engineer.md step 8 done before a QC engineer is paid for it. Read oldest first with
// `--name-status -M`: a pure rename (R100) of a guarded file is no touch and the guard follows the new path; a rename with an
// edit, a later edit at the new path, and a delete are touches. A merge commit counts only for the files its resolution changed
// (`--cc`), so integrating a tester's branch is no touch. History is what QC reads, so a later commit that restores the file
// doesn't clear it.
// For a crew the engine has a record of (engineRecord), the rule is the engine's one invariant (guardedOf below) and the body says
// so with `by: "engine"`; it also carries `redProof`, whether the crew's red proof is current, due or waived (redProofState), so the
// stage learns it from a call it already makes.
export function cmdTestsCheck(f: Flags): Obj {
  const c = crewCtx(f)
  const { touched, tests, mislabelled, engine, unverifiable } = guardedOf(c)
  // the engine's record of this crew cannot be used: nothing is checked from the commits' own labels in its place
  if (unverifiable !== undefined) throw refuse({ ok: false, touched: [], tests: [], by: 'engine', unverifiable, why: unverifiable })
  // a warning, never a refusal; the key is absent when no test-writer commit holds a non-test file
  const warn = mislabelled.length > 0 ? { mislabelled } : {}
  const more = engine === true ? { by: 'engine', redProof: redProofState(c) } : {}
  if (touched.length > 0) throw refuse({ ok: false, touched, tests, ...warn, ...more })
  return { ok: true, tests, ...warn, ...more }
}

// `commit-trailers --repo R [--commit SHA]`: the trailers git parses from one commit's message as JSON, so no caller parses
// `git log` output or quotes a format string. `trailers` is every parsed `Key: value` in order, `crew` and `role` the
// Ankur-Crew and Ankur-Role values (absent when git did not parse them), `unparsed` the Ankur-Crew or Ankur-Role keys that
// the message holds as a line but git does not read as a trailer (not in the last block, or a blank line inside it).
export function cmdCommitTrailers(f: Flags): Obj {
  const repo = repoOf(f)
  const commit = str(f, 'commit') || 'HEAD'
  if (!/^[A-Za-z0-9._\/~^@-]+$/.test(commit) || commit.startsWith('-')) throw usage(`bad --commit: ${commit}`)
  const sha = gitOrFail(repo, ['rev-parse', '--verify', '--end-of-options', `${commit}^{commit}`])
  const parsed = gitOrFail(repo, ['log', '-1', '--format=%(trailers:only,unfold)', sha]).split('\n').filter((l) => l.trim() !== '')
  const trailers = parsed.map((l) => { const i = l.indexOf(':'); return { key: l.slice(0, i).trim(), value: l.slice(i + 1).trim() } })
  const body = gitOrFail(repo, ['log', '-1', '--format=%B', sha])
  const seen = new Set(trailers.map((t) => t.key.toLowerCase()))
  const unparsed = ['Ankur-Crew', 'Ankur-Role'].filter((k) => !seen.has(k.toLowerCase()) && new RegExp(`^${k}:`, 'mi').test(body))
  const crew = trailers.find((t) => t.key.toLowerCase() === 'ankur-crew')?.value
  const role = trailers.find((t) => t.key.toLowerCase() === 'ankur-role')?.value
  return { ok: true, commit: sha, trailers, ...(crew !== undefined ? { crew } : {}), ...(role !== undefined ? { role } : {}), unparsed }
}
// `record`: every recorded path with its entry; `landed`: the ones a merge put there (a tester's, the target's), which the red
// proof lays down.
type Guard = { touched: Obj[]; tests: string[]; mislabelled: Obj[]; engine?: true; record?: [string, Entry][]; landed?: [string, Entry][]; unverifiable?: string }
type GuardCtx = { dir: string; slug: string; wt: string; target: string; repo: string }
// The acceptance command of a crew: the goal file's, else the plan's. undefined when neither can be read.
function acceptanceTextOf(c: { dir: string; slug: string }): string | undefined {
  try {
    const goalFile = `${c.dir}/goals/${c.slug}.md`
    const fromGoal = existsSync(goalFile) ? acceptanceCommand(readFileSync(goalFile, 'utf8')) : undefined
    const crew = loadPlan(c.dir).crews.find((x: unknown) => isObj(x) && x.slug === c.slug)
    return typeof fromGoal === 'string' ? fromGoal : typeof crew?.acceptanceTest === 'string' ? crew.acceptanceTest : undefined
  } catch {
    return undefined
  }
}
// The one test-protection rule, used by tests-check, integrate --role, sync, the red proof, finish and the start entry's
// `guarded`. A crew that never had an engine record (the project manager path, a direct crew) is judged by its commits'
// Ankur-Role trailers (byTrailers; `also` is a commit whose tree counts there when asking whether a named path exists).
//
// A crew with a record is under one invariant: every recorded file reads at the crew head exactly as recorded, mode and blob.
// The record is the engine's own rows, written when it merges: each file a test-writer branch landed, test or support file
// (expectOf), moved on only by another test-writer merge or by the target's own change to it. Beside those, each test file the
// acceptance command names is on record as the crew's base has it (absent, if it is not there), until a test-writer lands it.
// A row counts once the engine saw its merge completed (a `landed` row), or once its tip is part of the head; a merge it saw
// completed must stay part of the head. Nothing is read from a commit's trailers, its message or the shape of a merge.
// `touched` lists the recorded files that are not as recorded; putting a file back clears it. A crew whose record is lost,
// unreadable or no longer part of the branch's history (the commit it began at is not an ancestor of HEAD) is `unverifiable`:
// every caller refuses, none falls back to the trailers.
export function guardedOf(c: GuardCtx, also?: string): Guard {
  const rec = engineRecord(c.dir, c.slug)
  const none = (why: string): Guard => ({ touched: [], tests: [], mislabelled: [], engine: true, unverifiable: why })
  if (rec.broken !== undefined) return none(rec.broken)
  if (rec.rows.length === 0) return byTrailers(c, 'HEAD', also)
  const start = (rec.rows[0] as RoleRow).from
  if (run(c.wt, ['merge-base', '--is-ancestor', start, 'HEAD']).status !== 0) {
    return none(`the engine's role record of crew ${c.slug} began at ${start}, which is no ancestor of the crew head: the branch was rewritten, so who wrote its tests cannot be told`)
  }
  const partOfHead = (sha: string): boolean => run(c.wt, ['merge-base', '--is-ancestor', sha, 'HEAD']).status === 0
  const seenDone = new Map(rec.rows.filter((r) => r.role === 'landed' && r.head !== undefined).map((r) => [r.tip, r.head as string]))
  const landed = new Map<string, Entry>()
  for (const r of rec.rows) {
    if (r.expect === undefined) continue
    if (r.role !== 'start') {
      // A merge the engine saw completed counts, with or without a merge commit, and must still be part of the head: a branch
      // rewritten past it is refused, never read with a smaller record. One it did not see completed counts once its tip is in.
      const done = seenDone.get(r.tip)
      if (done !== undefined && !partOfHead(done)) return none(`the merge of ${r.branch} that the engine recorded for crew ${c.slug} (${done}) is no longer part of the crew head: the branch was rewritten, so what its test-writers landed cannot be told`)
      if (done === undefined) {
        if (!partOfHead(r.tip)) continue
        // first seen in (a resolver concluded the merge): noted, so a later rewrite cannot take it back out unseen
        recordRole(c, { branch: r.branch, tip: r.tip, role: 'landed', from: start, head: gitOrFail(c.wt, ['rev-parse', 'HEAD']) })
      }
    }
    for (const [p, e] of Object.entries(r.expect)) landed.set(p, e)
  }
  const outside = outsideEngine(c, start, engineRecord(c.dir, c.slug).rows)
  if (outside !== undefined) return none(outside)
  const record = new Map(landed)
  const isTest = testFileRule(c.repo)
  const named = [...new Set((acceptanceTextOf(c) ?? '').split(/[\s"'`;&|<>()=]+/).map((t) => t.replace(/^\.\//, '')).filter((t) => t !== '' && !isAbsolutePath(t) && !t.startsWith('-') && !t.split('/').includes('..') && isTest(t) && !landed.has(t)))]
  if (named.length > 0) {
    const atBase = entriesAt(c.wt, baseOf(c.wt, c.target), named)
    for (const n of named) record.set(n, atBase.get(n) ?? null)
  }
  const paths = [...record.keys()].sort()
  const now = entriesAt(c.wt, 'HEAD', paths)
  const off = paths.filter((p) => !sameEntry(now.get(p) ?? null, record.get(p) ?? null))
  // With every recorded file in order: a commit made on the crew branch itself that calls itself a test-writer's left files
  // nobody recorded. They are named, never recorded by guessing.
  if (off.length === 0) {
    const stray = strayTesterFiles(c, start, engineRecord(c.dir, c.slug).rows, record)
    if (stray !== undefined) return none(stray)
  }
  const touched = [...((rec.rows[0] as RoleRow).oldTouched ?? []), ...(off.length > 0 ? [{ commit: gitOrFail(c.wt, ['rev-parse', 'HEAD']), role: 'unknown', files: off }] : [])]
  const sorted = (m: Map<string, Entry>): [string, Entry][] => [...m].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return { touched, tests: paths, mislabelled: [], engine: true, record: sorted(record), landed: sorted(landed) }
}
// What reached the crew branch outside the engine since the record began, as a reason the record cannot be used; undefined when
// nothing did. The crew branch's own line (its first-parent line) is read once. A merge commit on it must bring in only commits
// the engine was asked to merge (a tip on record, put there before the merge) or the target's own history: a merge made by hand
// brings in commits no rule ever looked at. A commit made on the line itself gets no rights from its label, and the file
// check reports any recorded file it changed (strayTesterFiles reads the rest).
function outsideEngine(c: GuardCtx, start: string, rows: RoleRow[]): string | undefined {
  const cannot = (why: string): string => `the crew branch of ${c.slug} could not be read back to where the engine's record began (${why}), so whether anything reached it outside the engine cannot be told`
  const log = run(c.wt, ['log', '--first-parent', '--merges', '--format=%H%x1f%P%x1e', 'HEAD', '--not', start])
  if (log.status !== 0) return cannot(log.err.trim().split('\n')[0] ?? '')
  const merges: { id: string; extra: string[] }[] = []
  for (const rec of log.out.split('\x1e').map((x) => x.replace(/^\n/, '')).filter((x) => x !== '')) {
    const x = rec.split('\x1f')
    const parents = x.length === 2 ? String(x[1]).trim().split(/\s+/).filter((p) => p !== '') : []
    if (!/^[0-9a-f]{40,64}$/.test(String(x[0])) || parents.length < 2) return cannot('a merge commit that does not read as one')
    merges.push({ id: String(x[0]), extra: parents.slice(1) })
  }
  const suspects = [...new Set(merges.flatMap((m) => m.extra))]
  if (suspects.length === 0) return undefined
  let unknown: Set<string>
  try {
    unknown = notVouchedFor(c, start, rows, suspects)
  } catch (e) {
    return cannot(e instanceof Error ? e.message : String(e))
  }
  const byHand = merges.filter((m) => m.extra.some((p) => unknown.has(p)))
  if (byHand.length > 0) {
    return `the crew branch of ${c.slug} holds a merge the engine did not make (${byHand.map((m) => `${m.id}, which brings in ${m.extra.filter((p) => unknown.has(p)).join(' and ')}`).join('; ')}): commits reached the crew branch outside the engine, so what its test-writers landed cannot be told. This needs the program manager: take that merge back off the crew branch and merge its branch with factory integrate, which checks it`
  }
  return undefined
}
// Which of `suspects` the engine cannot vouch for. It vouches for where the record began, for the target's history, and for
// what each branch on record brought in: the commits of its tip that the crew head it was merged onto (the row's `at`) did
// not hold. A row never vouches for what the crew branch already held when it was written, and a row that does not say
// which head that was vouches for nothing (`from` is where the record began, in every row). Throws its reason when git fails.
function notVouchedFor(c: GuardCtx, start: string, rows: RoleRow[], suspects: string[]): Set<string> {
  const exists = (rev: string): boolean => rev !== '' && run(c.wt, ['rev-parse', '--verify', '-q', '--end-of-options', `${rev}^{commit}`]).status === 0
  const list = (args: string[]): string[] => {
    const r = run(c.wt, ['rev-list', ...args])
    if (r.status !== 0) throw new Error(r.err.trim().split('\n')[0] ?? 'git rev-list failed')
    return r.out.split('\n').filter((x) => x !== '')
  }
  const base = [...new Set([start, notTarget(c.wt, c.target), `refs/remotes/origin/${c.target}`])].filter(exists)
  let left = new Set(list([...suspects, '--not', ...base]))
  for (const r of rows) {
    if (left.size === 0) break
    if (r.at === undefined || !exists(r.tip) || !exists(r.at)) continue
    for (const id of list([r.tip, '--not', r.at, ...base])) left.delete(id)
  }
  return new Set(suspects.filter((x) => left.has(x)))
}
// Files that a commit made on the crew branch itself left at the head with nobody's record, when that commit calls itself a
// test-writer's: a test-writer that committed in the crew worktree instead of on its own branch, or a branch put there by a
// fast-forward. The engine never fast-forwards the crew branch, so a test-writer's commit only ever comes in through a merge
// of its branch, which records its files; these were never recorded, so nothing would protect them and no proof would run
// them. The label is the commit's own word and is read only to refuse. Returns the reason, or undefined when there is none.
function strayTesterFiles(c: GuardCtx, start: string, rows: RoleRow[], record: Map<string, Entry>): string | undefined {
  const cannot = (why: string): string => `the crew branch of ${c.slug} could not be read back to where the engine's record began (${why}), so whether a test-writer committed on it cannot be told`
  const log = run(c.wt, ['log', '--first-parent', '--no-merges', '--format=%H%x1f%(trailers:key=Ankur-Role,valueonly,separator=%x2C)%x2C%(trailers:key=Truss-Role,valueonly,separator=%x2C)%x1e', 'HEAD', '--not', start]) // ankur-allow-truss
  if (log.status !== 0) return cannot(log.err.trim().split('\n')[0] ?? '')
  const mine: string[] = []
  for (const rec of log.out.split('\x1e').map((x) => x.replace(/^\n/, '')).filter((x) => x !== '')) {
    const x = rec.split('\x1f')
    if (x.length !== 2 || !/^[0-9a-f]{40,64}$/.test(String(x[0]))) return cannot('a commit that does not read as one')
    if (String(x[1]).split(',').some((v) => TESTER_LABELS.includes(v.trim().toLowerCase()))) mine.push(String(x[0]))
  }
  if (mine.length === 0) return undefined
  let unknown: Set<string>
  try {
    unknown = notVouchedFor(c, start, rows, mine)
  } catch (e) {
    return cannot(e instanceof Error ? e.message : String(e))
  }
  const found: { id: string; files: string[] }[] = []
  for (const id of mine.filter((m) => unknown.has(m))) {
    const d = run(c.wt, ['-c', 'core.quotepath=off', 'diff-tree', '--no-commit-id', '--name-only', '-r', '--no-renames', '--diff-filter=AM', '-z', id])
    if (d.status !== 0) return cannot(d.err.trim().split('\n')[0] ?? '')
    const paths = d.out.split('\0').filter((p) => p !== '' && !record.has(p))
    const now = entriesAt(c.wt, 'HEAD', paths)
    const files = paths.filter((p) => (now.get(p) ?? null) !== null).sort()
    if (files.length > 0) found.push({ id, files })
  }
  if (found.length === 0) return undefined
  return `the crew branch of ${c.slug} itself holds commits that call themselves a test-writer's, and their files are on nobody's record (${found.map((x) => `${x.id}: ${x.files.join(', ')}`).join('; ')}). The engine records a test-writer's files only when it merges that test-writer's branch, so nothing protects these and no proof runs them. This needs the program manager: take those commits off the crew branch onto a branch of their own and merge it with factory integrate --role tester`
}
// The files the red proof lays on the crew's base (check.ts cmdRedProof), each with its mode and blob (null: removed). For a crew
// whose record holds files a merge landed: exactly those entries, from the record, never from the head. For a crew with none (no
// test-writer: a builder writes the tests): every file of the crew's diff that is a test by name or that the acceptance command
// names, as the head has it. `touched` is the guard's: a proof is only run on a head whose recorded files are in order.
// `fingerprint` is a hash of the acceptance command and of every entry laid down, modes included.
export function proofTests(c: GuardCtx, command: string): { base: string; head: string; files: { path: string; mode: string | null; blob: string | null }[]; touched: Obj[]; fingerprint: string } {
  const base = baseOf(c.wt, c.target)
  const head = gitOrFail(c.wt, ['rev-parse', 'HEAD'])
  const g = guardedOf(c)
  if (g.unverifiable !== undefined) throw refuse({ ok: false, proved: false, why: g.unverifiable })
  let files: { path: string; mode: string | null; blob: string | null }[]
  if (g.landed !== undefined && g.landed.length > 0) files = g.landed.map(([p, e]) => ({ path: p, mode: e === null ? null : e.mode, blob: e === null ? null : e.blob }))
  else {
    const isTest = testFileRule(c.repo)
    const named = new Set(command.split(/[\s"'`;&|<>()=]+/).map((t) => t.replace(/^\.\//, '')).filter((t) => t !== '' && !isAbsolutePath(t) && !t.startsWith('-') && !t.split('/').includes('..')))
    const paths = gitOrFail(c.wt, ['diff', '--name-only', '--no-renames', '-z', base, head]).split('\0').filter((p) => p !== '' && (isTest(p) || named.has(p))).sort()
    const now = entriesAt(c.wt, head, paths)
    files = paths.map((p) => ({ path: p, mode: now.get(p)?.mode ?? null, blob: now.get(p)?.blob ?? null }))
  }
  const fingerprint = createHash('sha256').update(JSON.stringify([command, ...files.map((x) => [x.path, x.mode ?? '', x.blob ?? ''])])).digest('hex')
  return { base, head, files, touched: g.engine === true ? g.touched : [], fingerprint }
}
// The record `factory red-proof` writes, and whether it still holds: `waived` when the program manager accepted the crew's tests
// as they are (red-proof --accept), `current` when the proof passed; either holds only for the acceptance command and the test
// files the crew has now (the record's fingerprint), so a changed test or command makes it `due` again, as does a record that
// cannot be read or checked. finish reads the same state, from disk, for every crew the engine has a record of.
export const RED_PROOF_FILE = (dir: string, slug: string): string => `${CREW_STATE(dir, slug)}/red-proof.json`
export function redProofState(c: GuardCtx): 'current' | 'due' | 'waived' {
  const rec = readQuiet(RED_PROOF_FILE(c.dir, c.slug))
  if (!isObj(rec)) return 'due'
  if ((rec.waived !== true && rec.proved !== true) || typeof rec.fingerprint !== 'string' || typeof rec.command !== 'string') return 'due'
  try {
    const command = acceptanceTextOf(c)
    if (command === undefined || rec.acceptanceTest !== command) return 'due'
    if (proofTests(c, rec.command).fingerprint !== rec.fingerprint) return 'due'
  } catch {
    return 'due'
  }
  return rec.waived === true ? 'waived' : 'current'
}
// The trailer rule over <base>..<end>.
function byTrailers(c: GuardCtx, end: string, also?: string): Guard {
  const isTest = testFileRule(c.repo)
  const out = gitOrFail(c.wt, ['-c', 'core.quotepath=off', 'log', '--cc', '--name-status', '-M', '--format=%x00%H %(trailers:key=Ankur-Role,valueonly,separator=%x2C)%(trailers:key=Truss-Role,valueonly,separator=%x2C)', `${baseOf(c.wt, c.target)}..${end}`]) // ankur-allow-truss
  // a merge commit's --cc name list holds every file that differs from all parents, a clean auto-merge included; the resolver
  // wrote a line of it only when the combined diff of that file has a hunk
  const merges = new Set(gitOrFail(c.wt, ['log', '--merges', '--format=%H', `${baseOf(c.wt, c.target)}..${end}`]).split('\n').map((l) => l.trim()).filter(Boolean))
  const hunked = (sha: string, file: string): boolean => gitOrFail(c.wt, ['-c', 'core.quotepath=off', 'show', '--cc', '--format=', sha, '--', file]) !== ''
  // Oldest first; each entry is a status letter (R keeps its score) with the old path and, for a rename, the new one.
  const commits = out.split('\0').filter((b) => b.trim() !== '').map((b) => {
    const [first = '', ...rest] = b.split('\n')
    const [sha = '', roles = ''] = first.split(' ')
    const entries = rest.filter((l) => l.trim() !== '').map((l) => {
      const [st = '', p1 = '', p2 = ''] = l.split('\t').map(gitPath)
      return { st, from: p1, to: st.startsWith('R') || st.startsWith('C') ? p2 : p1 }
    })
    return { sha, roles: roles.split(',').map((r) => r.trim()).filter(Boolean), entries }
  }).reverse()
  // Also guarded: every existing repo-relative path the crew's acceptanceTest names.
  const plan = loadPlan(c.dir)
  const crew = Array.isArray(plan.crews) ? plan.crews.find((x: unknown) => isObj(x) && x.slug === c.slug) : undefined
  const base = baseOf(c.wt, c.target)
  // the goal file's command wins, as in `factory check`; a malformed section is that command's refusal, not this rule's
  const goalFile = `${c.dir}/goals/${c.slug}.md`
  const fromGoal = existsSync(goalFile) ? acceptanceCommand(readFileSync(goalFile, 'utf8')) : undefined
  const accepted = typeof fromGoal === 'string' ? fromGoal : crew?.acceptanceTest
  const named = typeof accepted === 'string'
    ? accepted.split(/[\s"'`;&|<>()=]+/).map((t: string) => t.replace(/^\.\//, '')).filter((t: string) => t !== '' && !isAbsolutePath(t) && !t.startsWith('-') && !t.split('/').includes('..') && (existsSync(`${c.wt}/${t}`) ? statSync(`${c.wt}/${t}`).isFile() : run(c.wt, ['cat-file', '-e', `${base}:${t}`]).status === 0 || (also !== undefined && run(c.wt, ['cat-file', '-e', `${also}:${t}`]).status === 0)))
    : []
  const guarded = new Set<string>(named.filter(isTest))
  const touched: Obj[] = []
  const mislabelled: Obj[] = [] // test-writer commits' non-test files, oldest first
  for (const x of commits) {
    const role = x.roles.find((r) => r === 'builder' || r === 'resolver')
    const writer = x.roles.includes('test-writer')
    const files: string[] = []
    const wrong: string[] = []
    for (const e of x.entries) {
      const renamed = e.st.startsWith('R')
      if (writer) {
        if (renamed) guarded.delete(e.from)
        // the label guards only what is a test file by name: a product file under it is a mislabel, reported and left unguarded
        if (!e.st.startsWith('D')) { if (isTest(e.to)) guarded.add(e.to); else wrong.push(e.to) }
        continue
      }
      if (!guarded.has(e.from)) continue
      if (renamed && e.st === 'R100') { guarded.delete(e.from); guarded.add(e.to); continue }
      if (role !== undefined && (!merges.has(x.sha) || hunked(x.sha, e.to))) files.push(e.to)
      if (renamed) { guarded.delete(e.from); guarded.add(e.to) }
    }
    if (role !== undefined && !writer && files.length > 0) touched.push({ commit: x.sha, role, files })
    if (wrong.length > 0) mislabelled.push({ commit: x.sha, files: wrong })
  }
  return { touched, tests: [...guarded].sort(), mislabelled }
}

// A test file by layout, for any language. Backslashes read as `/`. By file name (case-sensitive where the language's
// convention is): `.test|spec|check.<ext>`, `test_*.py`, `tests.py`, `*_test.<ext>`, `*_spec.<ext>`, `*.snap`, `conftest.py`,
// `FooTest|FooTests|FooIT.java|kt|cs|swift|scala|groovy|php`, `testutil*` and `test_helpers*`. By directory segment: tests test
// __tests__ spec specs checks e2e fixtures testdata testutil __mocks__ __snapshots__ androidTest, and .NET or Swift `Foo.Tests`
// and `FooTests`. A product name that merely contains "test" (`testing.ts`, `contest.py`, `latest.ts`, `attestation/`) is not one.
// Every caller (guardedOf, the stress-fix test list and source filter in check.ts, ownTests in start.ts) wants this wide rule.
export function isTestPath(p: string): boolean {
  const parts = p.replace(/\\/g, '/').split('/')
  const b = parts[parts.length - 1] ?? ''
  const dirs = parts.slice(0, -1)
  return /\.(test|spec|check)\.[a-z]+$/i.test(b) || /^test_.*\.py$/.test(b) || b === 'tests.py' || b === 'conftest.py'
    || /_(test|spec)\.[a-z]+$/.test(b) || /\.snap$/.test(b)
    || /(^|[a-z0-9])(Tests?|IT)\.(java|kt|kts|cs|swift|scala|groovy|php)$/.test(b)
    || /^test[-_]?(utils?|helpers?)(\.|$)/i.test(b)
    || dirs.some((s) => ['tests', 'test', '__tests__', 'spec', 'specs', 'checks', 'e2e', 'fixtures', 'testdata', 'testutil', 'testutils', 'test_helpers',
      '__mocks__', '__snapshots__', 'androidTest'].includes(s) || /(^|[a-z0-9])Tests$|\.Tests?$/.test(s))
}
