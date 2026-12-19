// The crew git commands: sync, integrate, mark-merged, owns-check, owns-extend and tests-check. Moved unchanged from
// bin/factory.ts (0.31.0 item 5). Never imports factory.ts, whose top-level await would make an import cycle.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { acceptanceCommand } from './goal-file.ts'
import path from 'node:path'
import { configOf, isObj, need, refuse, repoPathOf, str, usage } from '../core.ts'
import type { Flags, Obj } from '../core.ts'
import { withLock } from '../lock.ts'
import { closeIfRunEnded } from '../inbox.ts'
import { concludeFrontmatterMerge, docOfFragment } from '../fragments.ts'
import { CREW_STATE, knowledgeShas } from './decisions.ts'
import { releaseSlot, runWorktreeSetup, setupFailure } from '../worktree-setup.ts'
import { frontmatter, ownStampFragment, ruleBookkeepingOnly, withoutBookkeeping } from './rule-bookkeeping.ts'
import { gateGit, knowledgeConfigRefusal, preMergeOf } from './knowledge-cmds.ts'
import { baseOf, crewBranch, crewWorktree, dirOf, gitOrFail, repoOf, run } from './cli.ts'
import { loadPlan, patchPlan, savePlan } from './plan-file.ts'
import { docKeysOf, knowledgeCfgOf, settingsOf } from './settings.ts'
import { appendDecision } from './log.ts'
import { crewRepoOf } from './crew-repo.ts'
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
  return mergeIn(c.wt, [c.target])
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
function untrailered(wt: string, target: string, branch: string): string[] {
  const r = run(wt, ['log', '--no-merges', '--format=%H %s%x1f%(trailers:key=Ankur-Crew,valueonly)%(trailers:key=Truss-Crew,valueonly)%x1f%(trailers:key=Ankur-Role,valueonly)%(trailers:key=Truss-Role,valueonly)%x1e', `HEAD..${branch}`, '--not', notTarget(wt, target)]) // ankur-allow-truss
  // fail closed: an unreadable range (an unknown target, a bad branch) is no proof that every commit carries a trailer
  if (r.status !== 0) throw refuse({ merged: false, conflicts: [], missingTrailers: [], why: `could not read the commits of ${branch} that ${target} does not hold, so their trailers are unchecked: ${r.err.trim().split('\n')[0] ?? ''}` })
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
  const trailers = unparsedTrailers(c.wt, c.target, branch)
  if (trailers.length > 0) throw refuse({ merged: false, conflicts: [], trailers })
  const missingTrailers = untrailered(c.wt, c.target, branch)
  if (missingTrailers.length > 0) throw refuse({ merged: false, conflicts: [], missingTrailers })
  // A branch whose merge would leave the crew head's tree unchanged (one the head already holds, even after a
  // rewrite split its commits) isn't merged. A conflict or a merge-tree failure falls back to the --no-ff merge below.
  const mt = run(c.wt, ['merge-tree', '--write-tree', 'HEAD', branch])
  const tree = mt !== undefined && mt.status === 0 ? mt.out.split('\n')[0]?.trim() : undefined
  if (tree !== undefined && tree !== '') {
    const now = run(c.wt, ['rev-parse', 'HEAD^{tree}'])
    if (now.status === 0 && now.out === tree) return { merged: true, contained: true, head: gitOrFail(c.wt, ['rev-parse', 'HEAD']) }
  }
  return mergeIn(c.wt, ['--no-ff', branch])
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
    run(repo, ['worktree', 'remove', '--force', wt])
    run(repo, ['worktree', 'prune'])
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
// path.matchesGlob's `**` skips dot segments; an owned `**` covers them.
function owned(file: string, g: string): boolean {
  file = file.replace(/\\/g, '/')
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
  const files = gitOrFail(c.wt, ['-c', 'core.quotepath=off', 'diff', '--no-renames', '--name-only', `${baseOf(c.wt, c.target)}...HEAD`]).split('\n').filter(Boolean)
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
  const added = new Set(gitOrFail(c.wt, ['-c', 'core.quotepath=off', 'diff', '--no-renames', '--diff-filter=A', '--name-only', `${baseOf(c.wt, c.target)}...HEAD`]).split('\n').filter(Boolean))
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
export function cmdTestsCheck(f: Flags): Obj {
  const { touched, tests, mislabelled } = guardedOf(crewCtx(f))
  // a warning, never a refusal; the key is absent when no test-writer commit holds a non-test file
  const warn = mislabelled.length > 0 ? { mislabelled } : {}
  if (touched.length > 0) throw refuse({ ok: false, touched, tests, ...warn })
  return { ok: true, tests, ...warn }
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
// The one guarded-set rule, used by tests-check and by the start entry's `guarded`.
export function guardedOf(c: { dir: string; slug: string; wt: string; target: string }): { touched: Obj[]; tests: string[]; mislabelled: Obj[] } {
  const out = gitOrFail(c.wt, ['-c', 'core.quotepath=off', 'log', '--cc', '--name-status', '-M', '--format=%x00%H %(trailers:key=Ankur-Role,valueonly,separator=%x2C)%(trailers:key=Truss-Role,valueonly,separator=%x2C)', `${baseOf(c.wt, c.target)}..HEAD`]) // ankur-allow-truss
  // a merge commit's --cc name list holds every file that differs from all parents, a clean auto-merge included; the resolver
  // wrote a line of it only when the combined diff of that file has a hunk
  const merges = new Set(gitOrFail(c.wt, ['log', '--merges', '--format=%H', `${baseOf(c.wt, c.target)}..HEAD`]).split('\n').map((l) => l.trim()).filter(Boolean))
  const hunked = (sha: string, file: string): boolean => gitOrFail(c.wt, ['-c', 'core.quotepath=off', 'show', '--cc', '--format=', sha, '--', file]) !== ''
  // Oldest first; each entry is a status letter (R keeps its score) with the old path and, for a rename, the new one.
  const commits = out.split('\0').filter((b) => b.trim() !== '').map((b) => {
    const [first = '', ...rest] = b.split('\n')
    const [sha = '', roles = ''] = first.split(' ')
    const entries = rest.filter((l) => l.trim() !== '').map((l) => {
      const [st = '', p1 = '', p2 = ''] = l.split('\t')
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
    ? accepted.split(/[\s"'`;&|<>()=]+/).map((t: string) => t.replace(/^\.\//, '')).filter((t: string) => t !== '' && !isAbsolutePath(t) && !t.startsWith('-') && !t.split('/').includes('..') && (existsSync(`${c.wt}/${t}`) ? statSync(`${c.wt}/${t}`).isFile() : run(c.wt, ['cat-file', '-e', `${base}:${t}`]).status === 0))
    : []
  const guarded = new Set<string>(named.filter(isTestPath))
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
        if (!e.st.startsWith('D')) { if (isTestPath(e.to)) guarded.add(e.to); else wrong.push(e.to) }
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
