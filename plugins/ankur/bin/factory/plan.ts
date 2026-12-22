// The plan commands: settings, plan-args, plan-write, plan-check and approve. Moved unchanged from bin/factory.ts (0.31.0
// item 5). Never imports factory.ts, whose top-level await would make an import cycle.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { configOf, flat, isObj, need, readText, refuse, str, usage } from '../core.ts'
import type { Flags, Obj } from '../core.ts'
import { withLock } from '../lock.ts'
import { profilesOf, workTypeErrors } from '../worktypes.ts'
import { fencedBlock, parsePlan } from '../../hooks/register.ts'
import { ltcHoldPlan, ltcPlan, ltcPlanGate, ltcPlanRejected } from '../guard.ts'
import { goalOf, RUN_GOAL } from '../../hooks/intake.ts'
import { stripBlanketSuite } from '../testmap.ts'
import { approvalProof, confirmApproval, onPlanApprove } from '../inbox.ts'
import { areaCovers, buildPersonas, parsePersonaFile, PERSONA_KEBAB, pathTokens, personaFault } from './personas.ts'
import { excludeScratch, retireBranch, retireWorktree, worktreesOf } from './retire.ts'
import type { RetireCtx, RetireWhy } from './retire.ts'
import { runOf } from './runs.ts'
import { archPath, dirOf, intOr, PLUGIN, repoOf, run } from './cli.ts'
import { loadPlan, patchPlan, savePlan } from './plan-file.ts'
import { docKeysOf, knowledgeArgsOf, settingsFor, settingsOf, validBranchName } from './settings.ts'
import { appendDecision } from './log.ts'
import { rolesWithTypes, scriptPathAuto } from './roles.ts'
import { contractOf, contractTextOf, goalSections, qcJudges } from './goal-file.ts'
import { engineOf, uxSaysOff } from './start.ts'
import { crewRepoSpecError, resolveCrewRepo, runWorkspaceOf, workspaceSessionOf } from './crew-repo.ts'

export function cmdSettings(f: Flags): Obj {
  return settingsFor(f, repoOf(f))
}

// Bug G (0.32.0): no goal item reaches planning without a worth review. The current run section of D/decisions.md (everything after
// the last `## Run` heading, or the whole file when there is none) must hold a `checker-<n> WORTH` line, or the PM's audited
// `worth review none: <evidence>` decision line saying the client typed every goal item this session. An unattended run has no
// client typing, so only a WORTH line counts there. Both lines are written by `decide` only.
const WORTH_LINE = /^- \d\d:\d\d \| checker-[1-9]\d* WORTH (worth|trim|drop): \S/
const WORTH_NONE = /^- \d\d:\d\d \| worth review none:\s*[^|\s][^|]*\|/
export function worthGate(dir: string): void {
  const p = `${dir}/decisions.md`
  const lines = (existsSync(p) ? readFileSync(p, 'utf8') : '').split(/\r?\n/)
  let start = 0
  lines.forEach((l, i) => {
    if (l.startsWith('## Run')) start = i + 1
  })
  const section = lines.slice(start)
  const unattended = existsSync(`${dir}/unattended.json`)
  if (section.some((l) => WORTH_LINE.test(l))) return
  if (!unattended && section.some((l) => WORTH_NONE.test(l))) return
  const how = "log each goal item's worth review with `decide --checker <n> --recommend <worth|trim|drop> --text T --outcome O`"
  throw refuse({
    error: unattended
      ? `no worth review in this run: an unattended run needs a checker WORTH line in ${p}; ${how}`
      : `no worth review in this run: ${p} has no checker WORTH line and no 'worth review none:' line since the last ## Run; ${how}, or, when the client typed every goal item this session, \`decide --line 'worth review none: <evidence> | <reason> | none | followed'\``,
  })
}

export function cmdPlanArgs(f: Flags): Obj {
  const dir = dirOf(f)
  const repo = repoOf(f)
  const brief = readText(need(f, 'brief-file'))
  const fix = str(f, 'fix')
  const fixErrors = fix !== undefined ? readText(fix) : undefined
  worthGate(dir)
  excludeScratch(repo)
  const cfg = configOf(repo)
  // review 10: the product-owner plan review reads the feature map, so the key (default docs/features.md) goes along when that file exists
  const featureMap = docKeysOf(repo).featureMap ?? 'docs/features.md'
  // a session that runs in a workspace folder has no checkout for Claude Code to fork a worktree from, so every plan role runs in
  // none (a worktree role would fail with WorktreeIsolationError), and the workflow tells the designer and checker where the repo is
  const ws = workspaceSessionOf(repo)
  const roles = rolesWithTypes(PLUGIN, [], cfg.roles)
  if (ws !== undefined) for (const r of Object.values(roles)) if (isObj(r) && r.isolation === 'worktree') r.isolation = 'none'
  return {
    ankur: {
      kind: 'plan', dir, repo, plugin: PLUGIN, schema: `${PLUGIN}/docs/plan.schema.json`, architecture: archPath(repo, cfg.architecture),
      maxParallelCrews: intOr(cfg.maxParallelCrews, 4, 1), reworkAllowance: intOr(cfg.reworkAllowance, 1, 0), roles, ...(ws !== undefined ? { workspace: ws } : {}),
      scriptPath: scriptPathAuto(PLUGIN, 'plan.js', str(f, 'scripts-dir'), repo, dir), personas: buildPersonas(repo, dir).personas, workTypes: profilesOf(cfg).profiles,
      ...(existsSync(`${repo}/${featureMap}`) ? { featureMap } : {}),
      // --fix: the plan-check errors the design engineer must fix; the workflow reads `fix` for its labels and `fixErrors` for the prompt
      ...(fixErrors !== undefined ? { fix: true, fixErrors } : {}),
      ...knowledgeArgsOf(repo, false),
    },
    brief,
  }
}

// The result text of the agent labelled `label` in a run: the last `result` journal line; a schema result is its `report` field.
export function cmdPlanWrite(f: Flags): Obj {
  const dir = dirOf(f)
  const run_ = runOf(need(f, 'transcript'))
  const label = need(f, 'label')
  const ids = new Set(run_.journal.filter((l) => l.type === 'started' && l.label === label).map((l) => l.agentId))
  const results = run_.journal.filter((l) => l.type === 'result' && ids.has(l.agentId))
  if (results.length === 0) throw usage(`no result for an agent labelled ${label} in ${run_.dir}`)
  const raw = results[results.length - 1].result
  const message = typeof raw === 'string' ? raw : isObj(raw) && typeof raw.report === 'string' ? raw.report : JSON.stringify(raw)
  const no = (reason: string): never => { throw refuse({ written: false, reason }) }
  // The structured result fields `planJson` (a JSON string or the plan object) and `planMd` win when they hold a plan / text;
  // the report's fenced blocks are the fallback (a designer's report may hold placeholder blocks while the fields hold the plan).
  let fieldJson: string | undefined
  if (isObj(raw) && raw.planJson !== undefined) {
    const s = typeof raw.planJson === 'string' ? raw.planJson : isObj(raw.planJson) ? JSON.stringify(raw.planJson) : undefined
    if (s !== undefined && parsePlan(s) !== undefined) fieldJson = s
  }
  const fieldMd = isObj(raw) && typeof raw.planMd === 'string' && raw.planMd.trim() !== '' ? raw.planMd : undefined
  const json = fieldJson ?? fencedBlock(message, '````json plan.json')
  const fencedMd = fencedBlock(message, '````markdown plan.md')
  // a stub or pointer field ("See plan.json.") is shorter than the fenced block and has no crew table: the fenced plan wins then
  const hasTable = (s: string): boolean => /^\s*\|.*\|\s*$/m.test(s)
  const stubMd = fieldMd !== undefined && fencedMd !== undefined && fieldMd.length < fencedMd.length && hasTable(fencedMd) && !hasTable(fieldMd)
  const md = fieldMd !== undefined && !stubMd ? fieldMd : fencedMd
  if (json === undefined || md === undefined) no(json === undefined ? 'no plan.json block' : 'no plan.md block')
  if (parsePlan(json as string) === undefined) no('the plan.json block is not a plan')
  const carried = JSON.parse((json as string).startsWith('﻿') ? (json as string).slice(1) : (json as string))
  if (!isObj(carried)) no('the plan.json block is not an object')
  // An unapproved plan is overwritten; an approved one with a running or planned crew is refused; otherwise (archive) it moves to plan-<approvedAt>.json/.md.
  // seen is the approvedAt the unlocked check saw; an approve that lands after it (a different value) is refused, never archived.
  const keepExisting = (archive: boolean, seen: unknown = null): unknown => {
    if (!existsSync(`${dir}/plan.json`)) return null
    let existing
    try {
      existing = parsePlan(readFileSync(`${dir}/plan.json`, 'utf8'))
    } catch {
      return no('kept the existing plan: it could not be read')
    }
    if (existing === undefined) return no('kept the existing plan: it is not a readable plan')
    if (existing.approvedAt === null) return null
    if (archive && existing.approvedAt !== seen) return no('kept the existing plan: it is approved')
    const live = existing.crews.filter((c: Obj) => c.status === 'running' || c.status === 'planned')
    if (live.length > 0) return no(`kept the existing plan: crew ${live.map((c: Obj) => String(c.slug)).join(', ')} of the earlier run is ${live.some((c: Obj) => c.status === 'running') ? 'running' : 'planned, not finished'}`)
    if (!archive) return existing.approvedAt
    const stamp = String(existing.approvedAt).replace(/[^A-Za-z0-9]/g, '').slice(0, 20) || 'run'
    let name = `plan-${stamp}`
    for (let n = 2; existsSync(`${dir}/${name}.json`) || existsSync(`${dir}/${name}.md`); n++) name = `plan-${stamp}-${n}`
    renameSync(`${dir}/plan.json`, `${dir}/${name}.json`)
    if (existsSync(`${dir}/plan.md`)) renameSync(`${dir}/plan.md`, `${dir}/${name}.md`)
    return existing.approvedAt
  }
  const seenApproved = keepExisting(false)
  // test-only sync point (unset in production): after the unlocked first check, write <gate>/checked, then wait for <gate>/go; a timeout fails closed
  const gate = process.env.ANKUR_TEST_PLAN_WRITE_GATE
  if (gate !== undefined && gate !== '') {
    writeFileSync(`${gate}/checked`, '')
    const until = Date.now() + 30000
    while (!existsSync(`${gate}/go`)) {
      if (Date.now() > until) no('kept the existing plan: the test gate timed out')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
  // contract-025 section 3 (A2): the designer's and checkers' LONG-TERM-COST lines go to the guard; rev is sha12 of the designer's result.
  // Run before the plan is written, so a guard that throws leaves no plan for approve to pass unguarded (fail closed).
  const texts = run_.journal
    .filter((l) => l.type === 'started' && typeof l.label === 'string' && /^(?:ankur|truss)-(designer|checker)/.test(l.label)) // ankur-allow-truss: a plan run started under the old name
    .flatMap((l) => {
      const r = run_.journal.filter((x) => x.type === 'result' && x.agentId === l.agentId).pop()?.result
      return r === undefined ? [] : [typeof r === 'string' ? r : isObj(r) && typeof r.report === 'string' ? r.report : JSON.stringify(r)]
    })
  const longTermCosts = ltcPlan(repoOf(f), dir, texts, createHash('sha256').update(message).digest('hex').slice(0, 12)).ids
  // under the plan lock, re-checking the existing plan: an owns-extend or approve that landed since the first check is not overwritten
  withLock(dir, 'plan', () => {
    const had = existsSync(`${dir}/plan.json`)
    keepExisting(true, seenApproved)
    // the replaced run's per-crew state (reply checkpoint, answers, learned, crew decisions) moves aside, so a new run's crew of the same slug starts clean
    if (had) {
      let name = 'run-state'
      for (let n = 2; existsSync(`${dir}/${name}`); n++) name = `run-state-${n}`
      for (const [sub, to] of [['crews', 'crews'], ['crew-decisions', 'decisions']]) {
        if (!existsSync(`${dir}/${sub}`)) continue
        mkdirSync(`${dir}/${name}`, { recursive: true })
        renameSync(`${dir}/${sub}`, `${dir}/${name}/${to}`)
      }
    }
    savePlan(dir, { ...carried, approvedAt: null })
  })
  writeFileSync(`${dir}/plan.md`, md as string)
  const left = retirePlanRun(f, dir, run_.id)
  const drafts = writePersonaDrafts(repoOf(f), dir, message)
  // the designer is done once its plan is written: the scratch folder a workspace session gave it goes (a --fix rerun makes it again)
  const scratch = designerScratchOf(repoOf(f), dir)
  if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true })
  return { written: true, longTermCosts, ...(left.length > 0 ? { leftWorktrees: left } : {}), ...(drafts.personas.length > 0 ? { personas: drafts.personas } : {}), ...(drafts.covered.length > 0 ? { personaCovered: drafts.covered } : {}),...(drafts.problems.length > 0 ? { personaProblems: drafts.problems } : {}) }
}

// The scratch folder plan.js gives the design engineer of a session that runs in a workspace folder (it has no worktree):
// <repo>/.ankur-scratch/<last segment of the ankur dir>/, the run's session id or its wave dir. undefined when there is none.
export function designerScratchOf(repo: string, dir: string): string | undefined {
  const last = path.basename(path.resolve(dir))
  if (last === '' || !/^[A-Za-z0-9._-]+$/.test(last) || last === '.' || last === '..') return undefined
  const p = `${flat(repo)}/.ankur-scratch/${last}`
  try {
    return statSync(p).isDirectory() ? p : undefined
  } catch {
    return undefined
  }
}

// The `PERSONA: <name>` lines of a design engineer's report, each followed by its whole file in one fenced block. A block that is
// malformed (the name is not kebab-case, no fence follows, the fence never closes, the file would not install) is a problem, not a draft.
export function personaDrafts(report: string): { drafts: { name: string; text: string }[]; problems: string[] } {
  const lines = report.replace(/\r\n?/g, '\n').split('\n')
  const drafts: { name: string; text: string }[] = []
  const problems: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^PERSONA:\s*`?([^`\s]*)`?\s*$/.exec(lines[i] as string)
    if (m === null) continue
    const name = m[1] as string
    let j = i + 1
    while (j < lines.length && (lines[j] as string).trim() === '') j++
    const open = /^(`{3,}|~{3,})/.exec(lines[j] ?? '')
    if (open === null) {
      problems.push(`PERSONA: ${name || '(no name)'} has no fenced block after it; not written`)
      continue
    }
    const fence = open[1] as string
    let k = j + 1
    while (k < lines.length && !((lines[k] as string).trim().startsWith(fence[0] as string) && /^(`+|~+)$/.test((lines[k] as string).trim()) && (lines[k] as string).trim().length >= fence.length)) k++
    if (k >= lines.length) {
      problems.push(`PERSONA: ${name || '(no name)'} has a fenced block that never closes; not written`)
      continue
    }
    i = k
    const text = lines.slice(j + 1, k).join('\n') + '\n'
    const fault = !PERSONA_KEBAB.test(name) ? 'the persona name must be kebab-case (lowercase letters, digits, hyphens)' : personaFault(name, parsePersonaFile(text))
    if (fault !== undefined) problems.push(`PERSONA: ${name || '(no name)'} is malformed: ${fault}; not written`)
    else drafts.push({ name, text })
  }
  return { drafts, problems }
}
// Writes each draft of the report to <dir>/personas/<name>.md (a later draft of the same name wins); lists them with their paths.
// A draft whose area tokens are all covered by the paths of an installed editing persona is not written: it is listed in `covered`. A draft with
// no area token is kept, since nothing says an installed persona covers it.
function writePersonaDrafts(repo: string, dir: string, report: string): { personas: { name: string; path: string }[]; covered: string[]; problems: string[] } {
  const { drafts, problems } = personaDrafts(report)
  const personas: { name: string; path: string }[] = []
  const covered: string[] = []
  const areas = Object.values(buildPersonas(repo).personas).flatMap((p) => (isObj(p) && p.readOnly === false && Array.isArray(p.paths) ? (p.paths as string[]) : []))
  // drafts of an earlier plan-write are this plan's no longer: a draft the report drops, or that is covered now, stays no live draft
  if (existsSync(`${dir}/personas`)) for (const n of readdirSync(`${dir}/personas`)) if (n.endsWith('.md')) rmSync(`${dir}/personas/${n}`, { force: true })
  for (const d of drafts) {
    const tokens = pathTokens(String(parsePersonaFile(d.text)?.fm.description ?? ''))
    if (tokens.length > 0 && tokens.every((t) => areas.some((a) => areaCovers(a, t)))) {
      if (!covered.includes(d.name)) covered.push(d.name)
      continue
    }
    if (!existsSync(`${dir}/personas`)) mkdirSync(`${dir}/personas`, { recursive: true })
    const p = `${dir}/personas/${d.name}.md`
    writeFileSync(p, d.text)
    if (!personas.some((x) => x.name === d.name)) personas.push({ name: d.name, path: p })
  }
  return { personas, covered: covered.filter((n) => !personas.some((x) => x.name === n)), problems }
}

// The plan run's worktrees (worktree-<run>-<n>) are done once its plan is written: each is retired, its tip archived when the target
// lacks it. Best effort: a failure leaves the worktree for the report, never fails plan-write.
function retirePlanRun(f: Flags, dir: string, runId: string): { path: string; branch: string; why: string }[] {
  const left: { path: string; branch: string; why: string }[] = []
  try {
    const repo = repoOf(f)
    const wts = worktreesOf(repo)
    const x: RetireCtx = { dir, repo, target: settingsOf(repo, dir).target, mainTop: wts[0]?.path ?? repo }
    const idRe = runId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const branchRe = new RegExp(`^worktree-${idRe}-\\d+$`)
    const o = { crew: 'plan', run: runId, why: 'merged' as RetireWhy }
    for (const w of wts) {
      if (w.branch === undefined || !branchRe.test(w.branch) || path.basename(w.path) !== w.branch.slice('worktree-'.length)) continue
      const kept = retireWorktree(x, w, o)
      if (kept !== undefined) left.push({ path: w.path, branch: w.branch, why: kept })
    }
    const heads = run(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/'])
    const out = new Set(worktreesOf(repo).map((w) => w.branch))
    for (const b of heads.status === 0 ? heads.out.split('\n') : []) if (branchRe.test(b) && !out.has(b)) retireBranch(x, b, { ...o, worktree: null })
  } catch {
    // no repo or settings: nothing retired
  }
  return left
}

// plan-cap: sets plan.maxParallelCrews under the plan lock and logs why. Running crews keep running when the cap drops below their count; start admits no new crew until the count falls.
export function cmdPlanCap(f: Flags): Obj {
  const dir = dirOf(f)
  const raw = need(f, 'max-parallel-crews')
  const n = /^[0-9]+$/.test(raw) ? Number(raw) : NaN
  if (!Number.isInteger(n) || n < 1 || n > 16) throw usage(`--max-parallel-crews must be an integer from 1 to 16, got ${raw}`)
  const reason = need(f, 'reason')
  let from = 4
  let running = 0
  patchPlan(dir, (plan) => {
    from = intOr(plan.maxParallelCrews, 4, 1)
    running = plan.crews.filter((c) => isObj(c) && c.status === 'running').length
    plan.maxParallelCrews = n
  })
  appendDecision(dir, `maxParallelCrews changed from ${from} to ${n} (${running} running): ${reason}`)
  return { ok: true, from, to: n, running }
}

const WORK_TYPES = ['feature', 'bugfix', 'migration', 'dependency', 'docs', 'refactor']
export const SLUG = /^(?!.*-[0-9]+$)[a-z0-9]+(?:-[a-z0-9]+)*$/

export function cmdPlanCheck(f: Flags): Obj {
  const plan = loadPlan(dirOf(f))
  const errors: string[] = []
  const contractWarnings: string[] = []
  const crews: Obj[] = plan.crews.filter(isObj)
  const name = (c: Obj): string => (typeof c.slug === 'string' ? c.slug : '?')
  const crewRepoUnchecked: string[] = []
  // contract-025 section 2: a crew's workType is version 4 only and checked against the profiles of the repo's config (the built-ins with no repo)
  const unattended = existsSync(`${dirOf(f)}/unattended.json`)
  let repoCfg: Obj = {}
  let repoDir: string | undefined
  try {
    repoDir = repoOf(f)
  } catch {
    // no --repo and the cwd is not in a git repository: the built-in profiles
  }
  // a malformed .claude/ankur.json is a usage error here, never a silent fall back to the built-ins
  if (repoDir !== undefined) repoCfg = configOf(repoDir)
  const profiles = profilesOf(repoCfg)
  const addOnce = (e: string): void => {
    if (!errors.includes(e)) errors.push(e)
  }
  if (plan.version !== 2 && plan.version !== 3 && plan.version !== 4) errors.push('plan: version must be 2, 3 or 4')
  // An optional run target must be a valid git branch name
  if (Object.hasOwn(plan, 'target') && (typeof plan.target !== 'string' || !validBranchName(plan.target))) errors.push(`plan: target must be a valid git branch name, got ${JSON.stringify(plan.target)}`)
  const goalIds: string[] = []
  if (plan.version === 2 || plan.version === 3 || plan.version === 4) {
    // plan.schema.json: top-level goals and a crew's goal are version 3 only.
    if (plan.goals !== undefined) {
      if (plan.version === 2) errors.push('plan: goals is version 3 only')
      else if (!Array.isArray(plan.goals) || plan.goals.length === 0) errors.push('plan: goals must be a non-empty array')
      else {
        plan.goals.forEach((g: unknown, i: number) => {
          if (!isObj(g)) { errors.push(`plan: goals[${i}] must be an object`); return }
          const id = typeof g.id === 'string' ? g.id : '?'
          if (typeof g.id !== 'string' || !SLUG.test(g.id) || g.id.length > 100) errors.push(`plan: goals[${i}] id does not match the slug pattern`)
          else if (g.id === RUN_GOAL) errors.push(`plan: goals[${i}] id ${RUN_GOAL} is reserved for the run's first goal`)
          else if (goalIds.includes(g.id)) errors.push(`plan: goals[${i}] id ${id} is not unique`)
          else goalIds.push(g.id)
          if (typeof g.goal !== 'string' || g.goal === '') errors.push(`plan: goals[${i}] (${id}) goal must be a non-empty string`)
          if (typeof g.addedAt !== 'string') errors.push(`plan: goals[${i}] (${id}) addedAt must be a date-time string`)
          if (g.approval !== 'auto' && g.approval !== 'client') errors.push(`plan: goals[${i}] (${id}) approval must be auto or client`)
          if (g.approvedAt !== null && typeof g.approvedAt !== 'string') errors.push(`plan: goals[${i}] (${id}) approvedAt must be a date-time string or null`)
          else if (g.approval === 'auto' && g.approvedAt === null) errors.push(`plan: goals[${i}] (${id}) approvedAt must be a string on an auto goal`)
          if (Object.hasOwn(g, 'goalCheck') && (typeof g.goalCheck !== 'string' || g.goalCheck.trim() === '')) errors.push(`plan: goals[${i}] (${id}) goalCheck must be a non-empty string`)
        })
      }
    }
  }
  // Approval no longer follows stage 0; it is client when a client trigger, a long-term cost or the brief says so
  if (plan.approval !== 'auto' && plan.approval !== 'client') errors.push('plan: approval must be auto or client')
  // The goal-wide check the program manager runs after the goal's last merge; optional at every version
  if (Object.hasOwn(plan, 'goalCheck') && (typeof plan.goalCheck !== 'string' || plan.goalCheck.trim() === '')) errors.push('plan: goalCheck must be a non-empty string')
  for (const c of crews) {
    const s = name(c)
    if (typeof c.slug !== 'string' || !SLUG.test(c.slug)) errors.push(`${s}: slug does not match the slug pattern`)
    else if (c.slug === 'ankur') errors.push(`${s}: ankur is a reserved slug`)
    if (c.goal !== undefined) {
      if (plan.version === 2) errors.push(`${s}: goal is version 3 only`)
      else if (plan.version >= 3 && (typeof c.goal !== 'string' || (c.goal !== RUN_GOAL && !goalIds.includes(c.goal)))) errors.push(`${s}: goal ${JSON.stringify(c.goal)} is neither ${RUN_GOAL} nor a goal in the plan's goals`)
    }
    // process, qc and red are version 4 only; qc and red belong to a lean crew; estAgents limits per size
    const hasProc = Object.hasOwn(c, 'process')
    const hasQc = Object.hasOwn(c, 'qc')
    const hasRed = Object.hasOwn(c, 'red')
    if (plan.version === 4) {
      if (hasProc && c.process !== 'solo' && c.process !== 'lean' && c.process !== 'full') errors.push(`${s}: process must be solo, lean or full`)
      const lean = c.process === 'lean'
      for (const [k, has] of [['qc', hasQc], ['red', hasRed]] as const) {
        if (lean) {
          if (typeof c[k] !== 'boolean') errors.push(`${s}: ${k} must be a boolean on a lean crew`)
        } else if (has) errors.push(`${s}: ${k} is lean only`)
      }
      const est = c.estAgents
      if (typeof est === 'number') {
        if (c.process === 'solo' && est > 1) errors.push(`${s}: estAgents ${est} is above 1 for a solo crew`)
        if (lean && est > 3) errors.push(`${s}: estAgents ${est} is above 3 for a lean crew`)
        else if (lean && est > 2 && c.qc !== true) errors.push(`${s}: estAgents ${est} is above 2 for a lean crew without qc`)
      }
    } else {
      if (hasProc) errors.push(`${s}: process is version 4 only`)
      if (hasQc) errors.push(`${s}: qc is version 4 only`)
      if (hasRed) errors.push(`${s}: red is version 4 only`)
    }
    if (Object.hasOwn(c, 'workType') && plan.version !== 4) errors.push(`${s}: workType is version 4 only`)
    // contract-025: when D/unattended.json exists every crew needs a workType, whatever the plan version
    if (plan.version !== 4 && unattended && !Object.hasOwn(c, 'workType')) errors.push(`${s}: workType is required in an unattended run; unattended runs need a version 4 plan with workType`)
    if (plan.version === 4) {
      if (Object.hasOwn(c, 'workType') && !WORK_TYPES.includes(c.workType)) errors.push(`${s}: workType must be one of ${WORK_TYPES.slice(0, -1).join(', ')} or ${WORK_TYPES[WORK_TYPES.length - 1]}`)
      else if (!Object.hasOwn(c, 'workType') && unattended) errors.push(`${s}: workType is required in an unattended run`)
      for (const e of workTypeErrors(plan, c, profiles.profiles, { unattended })) addOnce(e)
    }
    if (Object.hasOwn(c, 'ux') && typeof c.ux !== 'boolean') errors.push(`${s}: ux must be a boolean`)
    // a ## UX section that contradicts plan.json ux (ux false but the section asks for UX; ux true but the section says none)
    if (typeof c.ux === 'boolean' && typeof c.slug === 'string' && SLUG.test(c.slug)) {
      const gf = `${dirOf(f)}/goals/${c.slug}.md`
      const uxSection = existsSync(gf) ? goalSections(readFileSync(gf, 'utf8')).UX : undefined
      if (c.ux === true && existsSync(gf) && (uxSection === undefined || uxSection === '')) errors.push(`${s}: ux is true but the goal file ${gf} has no ## UX section; the design engineer writes one into every ux-on crew goal file`)
      if (uxSection !== undefined && uxSection !== '') {
        if (c.ux === false && !uxSaysOff(uxSection)) errors.push(`${s}: plan.json ux is false but the goal file's ## UX section asks for UX; make the section say "none" or set ux true`)
        if (c.ux === true && uxSaysOff(uxSection)) errors.push(`${s}: plan.json ux is true but the goal file's ## UX section says UX is off; change one of them`)
      }
    }
    // the crew contract: every planned crew QC judges carries one, in plan.json's `contract` lines (the design engineer's,
    // checked here while the plan is a draft) and then in its goal file's ## Contract section (the main session writes it
    // from those lines; start refuses a judged crew without a valid one). A merged or dropped crew is past its build, and a
    // crew already running was briefed when it started, so an amend of a plan written before contracts is not refused for
    // those; a contract that is there must still parse.
    if (typeof c.slug === 'string' && SLUG.test(c.slug) && c.status !== 'merged' && c.status !== 'dropped') {
      const gf = `${dirOf(f)}/goals/${c.slug}.md`
      const judged = qcJudges(plan.version, c) && (c.status === 'planned' || c.status === undefined)
      if (Object.hasOwn(c, 'contract') && (!Array.isArray(c.contract) || !c.contract.every((l: unknown) => typeof l === 'string'))) errors.push(`${s}: contract must be an array of strings, one "Requirement: ... | Test: ..." or "Docs: ..." item each`)
      else {
        const fromPlan = Array.isArray(c.contract) ? contractOf(`## Contract\n\n${contractTextOf(c.contract)}\n`) : undefined
        if (fromPlan !== undefined && 'error' in fromPlan) errors.push(`${s}: plan.json contract: ${fromPlan.error}`)
        const fromGoal = existsSync(gf) ? contractOf(readFileSync(gf, 'utf8')) : null
        if (fromGoal !== null && fromGoal !== undefined && 'error' in fromGoal) errors.push(`${s}: goal file ${gf}: ${fromGoal.error}`)
        else if (judged && fromGoal === undefined) errors.push(`${s}: the goal file ${gf} has no ## Contract section; write it from plan.json's contract lines, with a "- Requirement: ... | Test: ..." line per requirement and a "- Docs:" line`)
        else if (judged && fromGoal === null && fromPlan === undefined) contractWarnings.push(`${s}: no contract yet: plan.json has no contract lines and the goal file is not written; the design engineer gives every crew QC judges its contract lines, and start refuses the crew without a ## Contract section`)
      }
    }
    // a crew in another repo of the workspace names it; it runs only as a Workflow crew, so never solo or lean (direct)
    // A designer checks its draft from a scratch dir that is no run's, so it names the workspace with --workspace; with neither,
    // only the value itself is checked and a warning says the folder was not.
    if (Object.hasOwn(c, 'repo')) {
      const bad = crewRepoSpecError(c.repo)
      const ws = str(f, 'workspace')
      if (bad !== undefined) errors.push(`${s}: ${bad}`)
      else if (c.process === 'solo' || c.process === 'lean') errors.push(`${s}: process ${c.process} runs direct in the session's own checkout; a crew that names a repo needs process full`)
      else if (repoDir === undefined) errors.push(`${s}: repo needs --repo, the run's own repo, to be checked`)
      else if (ws === undefined && runWorkspaceOf(dirOf(f)) === undefined) crewRepoUnchecked.push(name(c))
      else {
        const where = resolveCrewRepo(dirOf(f), repoDir, c.repo, { ...(ws === undefined ? {} : { workspace: ws }), bind: false })
        if ('error' in where) errors.push(`${s}: ${where.error}`)
      }
    }
    if (plan.approvedAt === null && c.status !== 'planned') errors.push(`${s}: status must be planned on an unapproved plan, not ${JSON.stringify(c.status)}`)
  }
  // Crews may share files. Two crews' owns may overlap, in one stage or across goals, and no crew of a stage has to own a
  // rule file: each crew builds in its own worktree and they merge one at a time on the program manager's go-ahead.
  for (const e of profiles.errors) addOnce(e)
  // A session that runs in a workspace folder (no checkout) gives a home-repo Workflow crew member checkouts, but start refuses a
  // home crew whose agents would take Claude Code worktrees from the session's checkout: a solo or lean crew (direct, unless merge is
  // single) and a project manager path crew (## Engine project-manager in its goal file, or merge single). A direct crew is an error,
  // as for a crew in another repo: the design engineer gives it process full. A project manager path crew is a warning, since the
  // design engineer cannot change its goal file's ## Engine or the merge mode, and start's hand-off item asks for a session in the repo.
  const ws = repoDir === undefined ? undefined : workspaceSessionOf(repoDir)
  const pmPath: string[] = []
  if (ws !== undefined) {
    const merge = typeof repoCfg.merge === 'string' && repoCfg.merge !== '' ? repoCfg.merge : 'sequential'
    for (const c of crews) {
      if ((c.repo !== undefined && c.repo !== '' && c.repo !== null) || (c.status !== 'planned' && c.status !== undefined)) continue
      if ((c.process === 'solo' || c.process === 'lean') && merge !== 'single') {
        errors.push(`${name(c)}: process ${String(c.process)} runs direct, whose agents take Claude Code worktrees from the session's checkout, but this session runs in the workspace folder ${ws}, which is not a git repo, so start refuses it here; a home-repo crew run from this session needs process full and ## Engine workflow`)
        continue
      }
      const gf = typeof c.slug === 'string' && SLUG.test(c.slug) ? `${dirOf(f)}/goals/${c.slug}.md` : undefined
      const sections = gf !== undefined && existsSync(gf) ? goalSections(readFileSync(gf, 'utf8')) : undefined
      if (merge === 'single' || (sections !== undefined && engineOf(sections, merge, false).engine !== 'workflow')) pmPath.push(name(c))
    }
  }
  if (errors.length > 0) throw refuse({ ok: false, errors })
  const warnings = stageWarnings(dirOf(f), crews)
  if (crewRepoUnchecked.length > 0) warnings.push(`crews ${crewRepoUnchecked.join(', ')} name a repo, but this dir is no workspace run's and no --workspace was given, so those repos were not looked at; run plan-check --workspace <folder> to check them`)
  if (pmPath.length > 0) warnings.push(`crews ${pmPath.join(', ')} of the home repo run on the project manager path, whose agents take Claude Code worktrees from the session's checkout, but this session runs in the workspace folder ${ws}, which is not a git repo, so start refuses them here and opens an item asking for a session started in ${repoDir}; give them ## Engine workflow (and a merge mode other than single) to run them from this session`)
  warnings.push(...contractWarnings)
  warnings.push(...sharedFileWarnings(dirOf(f), crews))
  // a bare-directory owns entry (`dir/`) is read as `dir/**` by owns-check and the stage split; say so, so a plan that meant it is explicit
  for (const c of crews) for (const g of Array.isArray(c.owns) ? c.owns : []) if (typeof g === 'string' && g.endsWith('/')) warnings.push(`crew ${name(c)}: owns entry ${g} is a bare directory, read as ${g}**; write ${g}** to say so`)
  // 0.31.0 item 1: the green check runs the tests the diff reaches, and the full suite runs before merge only when the selection
  // cannot bound the crew's change and once at goal check, so a trailing whole-suite step only slows every check; factory check
  // cuts it (stripBlanketSuite), and the plan should drop it
  for (const c of crews) if (typeof c.acceptanceTest === 'string' && stripBlanketSuite(c.acceptanceTest).blanket) warnings.push(`crew ${name(c)}: the acceptance test ends with the whole test suite (npm test); the green check runs the tests the diff reaches, and the full suite runs before merge only when the selection cannot bound the change, and once at goal check, so drop that step`)
  // a file owned (by exact path, not glob) by more than half of a goal's crews, in a goal of 3 crews or more, is a hotspot
  const byGoal = new Map<string, any[]>()
  for (const c of crews) byGoal.set(goalOf(c), [...(byGoal.get(goalOf(c)) ?? []), c])
  for (const [g, gc] of byGoal) {
    if (gc.length < 3) continue
    const owners = new Map<string, Set<string>>()
    for (const c of gc) for (const o of Array.isArray(c.owns) ? c.owns : []) if (typeof o === 'string' && !/[*?[\]{}]/.test(o) && !o.endsWith('/')) owners.set(ownKey(c, o), (owners.get(ownKey(c, o)) ?? new Set()).add(name(c)))
    for (const [p, s] of owners) if (s.size * 2 > gc.length) warnings.push(`hotspot: ${p} is owned by ${s.size} of ${gc.length} crews${g === RUN_GOAL ? '' : ` of goal ${g}`}; propose a refactor goal first or one crew that owns it instead of serial merges`)
  }
  return { ok: true, unproved: crews.filter((c) => c.acceptanceTestProved === false).map(name), warnings }
}

// An owns entry as one file of the workspace: crews in different repos never share a file, so a crew's `repo` prefixes it.
// The repo part is spelled one way (forward slashes, no trailing slash, case folded on Windows), so `a\\b` and `a/b/` are one repo.
const ownKey = (c: Obj, o: string): string => {
  if (typeof c.repo !== 'string' || c.repo === '') return o
  const r = c.repo.replace(/\\/g, '/').replace(/\/+$/, '')
  return `${process.platform === 'win32' ? r.toLowerCase() : r}/${o}`
}

// A file two crews of one stage list in owns (identical literal entries only) needs an `Owner of <file>: <crew>` line in the goal's
// plan.md. Crews may share files, so a missing line only warns.
function sharedFileWarnings(dir: string, crews: Obj[]): string[] {
  const out: string[] = []
  const mdOf = (g: string): string => {
    try {
      return readFileSync(`${dir}/${g === RUN_GOAL ? 'plan.md' : `plan-${g}.md`}`, 'utf8')
    } catch {
      return ''
    }
  }
  const groups = new Map<string, Map<string, string[]>>()
  for (const c of crews) {
    if (!Number.isInteger(c.stage)) continue
    const key = `${goalOf(c)}\n${c.stage}`
    const files = groups.get(key) ?? new Map<string, string[]>()
    for (const o of new Set(Array.isArray(c.owns) ? c.owns : [])) {
      if (typeof o !== 'string' || /[*?[\]{}]/.test(o) || o.endsWith('/')) continue
      files.set(ownKey(c, o), [...(files.get(ownKey(c, o)) ?? []), typeof c.slug === 'string' ? c.slug : '?'])
    }
    groups.set(key, files)
  }
  for (const [key, files] of groups) {
    const [g, stage] = key.split('\n')
    const md = mdOf(g)
    for (const [file, owners] of files) {
      if (owners.length < 2) continue
      const esc = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      if (new RegExp(`^[\\s>*|-]*(?:\\*\\*)?Owner of \`?${esc}\`?(?:\\*\\*)?\\s*:`, 'mi').test(md)) continue
      out.push(`stage ${stage}: ${file} is owned by crews ${owners.join(' and ')}; add an owner line to ${g === RUN_GOAL ? 'plan.md' : `plan-${g}.md`}: \`Owner of ${file}: <crew>\``)
    }
  }
  return out
}

// A stage after a goal's first needs a `Why stage <n>: <crew> needs <crew>'s merged <what>` line in the goal's
// plan.md (plan-<id>.md for an added goal); bold (`**Why stage <n>:**`) and a table cell (`| Why stage <n>:`) count. A missing line warns only.
function stageWarnings(dir: string, crews: Obj[]): string[] {
  const out: string[] = []
  const goals = [...new Set(crews.map(goalOf))]
  for (const g of goals) {
    const mine = crews.filter((c) => goalOf(c) === g && Number.isInteger(c.stage))
    const stages = [...new Set(mine.map((c) => c.stage as number))].sort((a, b) => a - b)
    if (stages.length < 2) continue
    const file = g === RUN_GOAL ? 'plan.md' : `plan-${g}.md`
    let md = ''
    try {
      md = readFileSync(`${dir}/${file}`, 'utf8')
    } catch {
      // no plan.md: every later stage lacks its Why line
    }
    for (let k = 1; k < stages.length; k++) {
      const n = stages[k]
      if (new RegExp(`(?:^\\s*(?:[-*]\\s+)?|\\|\\s*)(?:\\*\\*)?Why stage ${n}(?::|\\*\\*:)`, 'm').test(md)) continue
      const tag = g === RUN_GOAL ? '' : ` of goal ${g}`
      out.push(`stage ${n}${tag}: no "Why stage ${n}:" line in ${file}; say which crew needs which earlier crew's merged work, or merge it into stage ${stages[k - 1]}`)
    }
  }
  return out
}

export function cmdApprove(f: Flags): Obj {
  const dir = dirOf(f)
  const by = need(f, 'by')
  if (by !== 'client' && by !== 'auto') throw usage('--by must be client or auto')
  const repo = repoOf(f)
  const plan = loadPlan(dir)
  const clientGoals = (Array.isArray(plan.goals) ? plan.goals : []).filter((g: unknown) => isObj(g) && g.approval === 'client').map((g: Obj) => String(g.id))
  if (plan.approvedAt !== null && plan.approvedAt !== undefined) {
    // The client's typed approve of the run item already approved the plan; the first --by client call with that proof confirms it
    if (by === 'client' && confirmApproval(repo, dir, str(f, 'item'))) return { approvedAt: plan.approvedAt }
    throw refuse({ error: `the plan is already approved (${String(plan.approvedAt)})` })
  }
  // auto never approves a goal that needs the client. A stage-0 crew alone no longer
  // needs the client; a plan whose own approval is client does, except in an unattended run, where the plan's client
  // triggers and open long-term costs are surfaced to the client and hold the merges of the crews they concern instead.
  const unattended = by === 'auto' && existsSync(`${dir}/unattended.json`)
  if (by === 'auto') {
    if (plan.approval === 'client' && !unattended) throw refuse({ error: "approve --by auto: the plan's approval is client, so it needs the client's approval", goals: [RUN_GOAL] })
    if (clientGoals.length > 0) throw refuse({ error: `approve --by auto: ${clientGoals.length === 1 ? 'goal' : 'goals'} ${clientGoals.join(', ')} ${clientGoals.length === 1 ? 'needs' : 'need'} the client's approval`, goals: clientGoals })
  }
  // approve --by client is the client's act; it passes only with the typed proof /ankur:inbox resolve requires.
  if (by === 'client') {
    const why = approvalProof(repo, dir, str(f, 'item'))
    if (why !== null) throw refuse({ error: `approve --by client: ${why}` })
  }
  const ltc = ltcPlanGate(repo, dir)
  let held: { ids: string[]; crews: string[] } | null = null
  if (unattended) {
    // A cost the client rejected still stops the run: building it anyway would ignore their answer.
    const rejected = ltcPlanRejected(repo, dir)
    if (rejected.length > 0) throw refuse({ error: 'long-term cost rejected by the client', ids: rejected })
    const trigger = plan.approval === 'client' ? "the plan's client triggers (its Client: lines in decisions.md and plan.md)" : null
    if (ltc.length > 0 || trigger !== null) held = ltcHoldPlan(repo, dir, { costs: ltc, clientTrigger: trigger, crews: heldCrews(plan) })
  } else if (ltc.length > 0) throw refuse({ error: 'long-term cost awaiting the client', ids: ltc })
  const s = settingsOf(repo, dir)
  const approvedAt = new Date().toISOString()
  patchPlan(dir, (p) => { p.approvedAt = approvedAt })
  appendDecision(dir, `plan approved (${by}): merge ${s.merge}, target ${s.target} from ${s.source}; approvedAt ${approvedAt}; scope frozen | the plan is approved by ${by}, so crews may start`)
  if (held === null) return { approvedAt }
  appendDecision(dir, `plan surfaced to the client (unattended): ${held.ids.join(', ')}; merges held for ${held.crews.join(', ')} | the crews build now and merge once the client approves`)
  return { approvedAt, surfaced: held.ids, heldCrews: held.crews }
}

// The crews whose merge waits for the client in an unattended run: the `change` crews (a new external service, a changed stored data shape
// or interface, a principle), and a crew with no verdict. A plan with none of those holds every crew: the hold must land somewhere.
function heldCrews(plan: Obj): string[] {
  const crews = (Array.isArray(plan.crews) ? plan.crews : []).filter(isObj)
  const change = crews.filter((c) => c.verdict !== 'extend' && c.verdict !== 'design').map((c) => String(c.slug))
  return change.length > 0 ? change : crews.map((c) => String(c.slug))
}
onPlanApprove((repo, dir, item) => {
  const at = loadPlan(dir).approvedAt // an approved plan is not confirmed here: only an explicit approve call confirms (confirmApproval)
  if (at !== null && at !== undefined) throw refuse({ error: `the plan is already approved (${String(at)})` })
  return cmdApprove({ repo, dir, by: 'client', item })
})
