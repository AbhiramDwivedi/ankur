// The start command, with resume: crew entries, crew state from earlier runs, carried answers and the --args-file form.
// Moved unchanged from bin/factory.ts (0.31.0 item 5). Never imports factory.ts, whose top-level await would make an import
// cycle.
import path from 'node:path'
import { accessSync, constants as fsConstants, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { CliError, configOf, flat, shellWord, isObj, listOf, need, parseLabel, readJson, refuse, str, usage } from '../core.ts'
import type { Flags, Obj } from '../core.ts'
import { releaseLease, takeLease, writeJsonAtomic } from '../lock.ts'
import { runWorktreeSetup, setupFailure, setupScriptOf } from '../worktree-setup.ts'
import { profilesOf } from '../worktypes.ts'
import { parsePlan, planVerdict, unbannered } from '../../hooks/register.ts'
import { goalOf, RUN_GOAL } from '../../hooks/intake.ts'
import { acceptanceCommand, contractOf, goalSections, qcJudges } from './goal-file.ts'
import { guardedOf, isTestPath, openEngineRecord, operationInProgress, ownsOutside, syncTarget } from './crew.ts'
import { clearJudged, CREW_STATE, followUpsOf, judgedOf, learnedOf, readQuiet, setCrewState } from './decisions.ts'
import { overrideWarning, requireGatesLive } from './hooks-live.ts'
import { redRecord } from './finish.ts'
import { escalate, resolveByRef, verifiedItems } from '../inbox.ts'
import { approvedCosts } from '../guard.ts'
import { qcReportText } from '../qc-report.ts'
import { buildPersonas } from './personas.ts'
import { admission, heldOnBusy } from './admit.ts'
import { excludeScratch } from './retire.ts'
import { crewRunsOf, directionOf, eventsOf, factorySpawned, firstLine, honouredReplan, isLive, labelFromOf, promptTask, runOf, runsNextTo, spentOf, uxSpentOf } from './runs.ts'
import type { RunAgent, WfRun } from './runs.ts'
import { archPath, baseOf, crewBranch as crewBranchOf, crewWorktree, gitOrFail, intOr, PLUGIN, repoOf, run, startDirOf } from './cli.ts'
import { loadPlan, patchPlan } from './plan-file.ts'
import { docKeysOf, knowledgeArgsOf, settingsOf } from './settings.ts'
import { appendDecision, appendEvent } from './log.ts'
import { resolveCrewRepo, workspaceSessionOf, workspaceSessionRefusal } from './crew-repo.ts'
import { crewScriptFor, modelsOf, roleDefaults, rolesWithTypes, scriptPathAuto } from './roles.ts'
import { loadWarned, memberWarnings, roleWarnings, saveWarned, stressWarnings, useSessionStart } from './warnings.ts'
import { packageTestOf, runnerOf } from '../testmap.ts'
import type { TestsConfig } from '../testmap.ts'

// ==== start ====

// The engine a goal file asks for: workflow only when `## Engine` starts with the word workflow; else project manager with the reason.
export function engineOf(sections: Record<string, string>, merge: string, noWorkflow: boolean): { engine: 'workflow' | 'project-manager'; reason: string } {
  if (merge === 'single') return { engine: 'project-manager', reason: 'merge mode single runs on the project manager path' }
  if (noWorkflow) return { engine: 'project-manager', reason: 'no Workflow tool in this session' }
  const text = sections.Engine
  if (text === undefined || text === '') return { engine: 'project-manager', reason: 'the goal file has no ## Engine section' }
  const m = /^(\w+)[\s:,.\-]*([\s\S]*)$/.exec(text)
  if (m?.[1].toLowerCase() === 'workflow') return { engine: 'workflow', reason: '' }
  return { engine: 'project-manager', reason: (m?.[2] ?? '').trim() || 'the goal file says project-manager' }
}

// Each `<n> <role> on <model> at effort <effort>` phrase in the goal file's `## Members` (a line, a bullet
// or part of a sentence; role builder(s) or tester(s), any case) as {builder?, tester?: {model, effort}}; any other text is prose.
// A counted phrase with a model other than opus or sonnet, an effort other than low or medium (R2: high and xhigh included), or two lines for
// one role that disagree gives `refuse`, the reason factory start refuses the crew with: it never lowers an effort silently.
export type Members = Partial<Record<'builder' | 'tester', { model: string; effort: string }>>
export function membersOf(section: string | undefined, goalFile: string): { members: Members; refuse?: string } {
  const members: Members = {}
  const tail = `factory start never lowers an effort silently. Set ## Engine to project-manager in ${goalFile} to run this crew on the project manager path.`
  // A goal file writes ## Members as sentences ("1 tester on Sonnet at effort medium writes the tests. Then 2 builders on Opus at
  // effort medium, split by file: ..."), so the phrase counts wherever it stands, not only as a whole line: a phrase the parser
  // skipped would run a high-effort ask at the default effort, the silent lowering R2 forbids.
  const phrase = /(?<![\w.])(\d+)\s+(builders?|testers?)\s+on\s+([A-Za-z][\w.-]*?)\s+at\s+effort\s+([A-Za-z]+)\b/gi
  for (const m of (section ?? '').matchAll(phrase)) {
    const [, n, word, model, effort] = [m[0], m[1], m[2].toLowerCase(), m[3].toLowerCase(), m[4].toLowerCase()]
    const role = word.startsWith('builder') ? 'builder' : 'tester'
    if (effort !== 'low' && effort !== 'medium') return { members, refuse: `## Members asks for ${n} ${word} at effort ${effort}; a workflow crew runs members at effort low or medium only, and ${tail}` }
    if (model !== 'opus' && model !== 'sonnet') return { members, refuse: `## Members asks for ${n} ${word} on ${model}; a workflow crew runs members on opus or sonnet only, and ${tail}` }
    const old = members[role]
    if (old !== undefined && (old.model !== model || old.effort !== effort)) {
      return { members, refuse: `## Members gives the ${role} two values, ${old.model} at effort ${old.effort} and ${model} at effort ${effort}; a workflow crew takes one model and effort per role, and ${tail}` }
    }
    members[role] = { model, effort }
  }
  return { members }
}

// Creates the crew worktree on branch ankur-<slug> from the target head, or reuses it when it is already there; `created` says which.
function ensureWorktree(repo: string, slug: string, target: string): { wt: string; created: boolean } {
  const wt = crewWorktree(repo, slug)
  if (existsSync(wt)) return { wt, created: false }
  mkdirSync(path.dirname(wt), { recursive: true })
  const branch = crewBranchOf(repo, slug)
  const exists = run(repo, ['rev-parse', '-q', '--verify', `refs/heads/${branch}`]).status === 0
  gitOrFail(repo, exists ? ['worktree', 'add', '-q', wt, branch] : ['worktree', 'add', '-q', '-b', branch, wt, target])
  return { wt, created: true }
}

// The crew's last run of the project's worktree setup, <dir>/crews/<slug>/worktree-setup.json {ok, exit, at, worktree}. It is written
// as not ok before the script starts, so a start that dies mid-setup leaves a setup that never succeeded.
const SETUP_FILE = (dir: string, slug: string): string => `${CREW_STATE(dir, slug)}/worktree-setup.json`
// Runs the repo's .claude/worktree-setup.* (bin/worktree-setup.ts) on a crew worktree start has just made, or on a reused one whose
// setup never succeeded (its record says not ok), so a failed setup runs again on the next start. A reused worktree with no record
// predates this and is left as it is. A repo with no script changes nothing. Returns the refused entry when the setup failed, so the
// crew is not launched: its reason carries the exit and the tail of the script's output.
export function crewSetupRefusal(dir: string, repo: string, slug: string, wt: string, created: boolean, platform: NodeJS.Platform = process.platform): Obj | undefined {
  if (setupScriptOf(repo, platform) === undefined) return undefined
  const rec = readQuiet(SETUP_FILE(dir, slug))
  const failedHere = isObj(rec) && rec.ok !== true && typeof rec.worktree === 'string' && rec.worktree === flat(wt)
  if (!created && !failedHere) return undefined
  mkdirSync(CREW_STATE(dir, slug), { recursive: true })
  writeJsonAtomic(SETUP_FILE(dir, slug), { ok: false, exit: null, at: new Date().toISOString(), worktree: flat(wt), running: true })
  const r = runWorktreeSetup({ repo, wt, name: path.basename(wt), log: `${CREW_STATE(dir, slug)}/worktree-setup.log`, platform })
  if (r === undefined) return undefined
  writeJsonAtomic(SETUP_FILE(dir, slug), { ok: r.ok, exit: r.exit, at: new Date().toISOString(), worktree: flat(wt), ...(r.slot !== undefined ? { slot: r.slot, portBase: r.portBase } : {}), ...(r.why !== undefined ? { why: r.why } : {}) })
  if (r.ok) {
    appendDecision(dir, `crew ${slug}: ran ${path.basename(r.script)} in ${path.basename(wt)} | slot ${r.slot}, ports ${r.portBase}-${(r.portBase ?? 0) + 9}${r.pids.length > 0 ? `; it left running ${r.pids.join(', ')}` : ''}`)
    return undefined
  }
  appendDecision(dir, `crew ${slug}: not started, ${setupFailure(r, wt)} | the next start runs it again`)
  return { slug, reason: `${setupFailure(r, wt)}. The crew was not started; fix the script or what it needs, then run start again, which runs the setup again. The output ends:\n${r.output}`, setup: { exit: r.exit, output: r.output, log: flat(r.log) } }
}

// Claims a planned crew under the plan lock (planned to running, only if plan.json still says planned), then creates
// its worktree and runs the project's worktree setup on it. Undefined when another process claimed the crew first; `refused` when the
// setup failed. A worktree or setup failure hands the claim back (running to planned) before it throws or refuses.
function claimedWorktree(dir: string, repo: string, slug: string, target: string): { wt: string } | { refused: Obj } | undefined {
  let won = false
  patchPlan(dir, (p) => {
    const e = p.crews.find((x: Obj) => isObj(x) && x.slug === slug)
    if (e !== undefined && e.status === 'planned') {
      e.status = 'running'
      won = true
    }
  })
  if (!won) return undefined
  const handBack = (): void => patchPlan(dir, (p) => { const e = p.crews.find((x: Obj) => isObj(x) && x.slug === slug); if (e !== undefined && e.status === 'running') { e.status = 'planned' } })
  let made: { wt: string; created: boolean }
  let refused: Obj | undefined
  try {
    made = ensureWorktree(repo, slug, target)
    refused = crewSetupRefusal(dir, repo, slug, made.wt, made.created)
  } catch (err) {
    handBack()
    throw err
  }
  if (refused !== undefined) {
    handBack()
    return { refused }
  }
  return { wt: made.wt }
}

// A start that died after claimedWorktree set the crew running and before its spawn event leaves a
// running workflow crew that no start form can restart (no spawn event, so it is neither stale nor resumable). Such a crew
// never ran anything, so it goes back to planned, in plan.json and in the in-memory plan, and the loop below starts it.
// A direct (solo or lean) crew writes no spawn event, so its sign of a start that died is no crew worktree.
function reclaimOrphans(dir: string, repo: string, plan: Obj, merge: string, noWorkflow: boolean): void {
  // A crew that start listed under projectManagers has a `pm-crew` event: the project manager sets it running by hand, with no spawn event.
  const pmCrew = (slug: string): boolean => eventsOf(dir).some((e) => e.event === 'pm-crew' && e.crew === slug && e.by === 'factory')
  const orphaned = (c: Obj): boolean => isDirect(c) ? !existsSync(crewWorktree(repo, String(c.slug))) : !pmCrew(String(c.slug)) && factorySpawned(dir, String(c.slug)) === undefined
  const orphans = plan.crews.filter((c: unknown) => {
    if (!isObj(c) || c.status !== 'running' || !orphaned(c)) return false
    if (isDirect(c)) return true
    const goalFile = `${dir}/goals/${String(c.slug)}.md`
    if (!existsSync(goalFile)) return false
    return engineOf(goalSections(readFileSync(goalFile, 'utf8')), merge, noWorkflow).engine === 'workflow'
  }) as Obj[]
  if (orphans.length === 0) return
  const slugs = new Set(orphans.map((c) => String(c.slug)))
  patchPlan(dir, (p) => {
    for (const e of p.crews) if (isObj(e) && slugs.has(String(e.slug)) && e.status === 'running' && orphaned(e))e.status = 'planned'
  })
  for (const c of orphans) c.status = 'planned'
  for (const s of slugs) appendDecision(dir, `crew ${s} was left running by a start that died before its spawn event; set back to planned and started again`)
}

export type StartCtx = { dir: string; repo: string; roles: Obj; settings: { merge: string; target: string; source: string }; plan: Obj; scriptPath: string; arch: string; adrs: string[]; models: Record<string, string> }
// The start context of one crew: the run's own for a crew with no `repo`, else one whose repo, target, architecture doc
// and ADRs are the crew repo's. The run dir, plan, roles and script stay the run's. An error when the crew's `repo` does not resolve.
export function crewStartCtx(c: StartCtx, crew: Obj): { ctx: StartCtx; cross: boolean } | { error: string } {
  const r = resolveCrewRepo(c.dir, c.repo, crew.repo)
  if ('error' in r) return r
  if (!r.cross) return { ctx: c, cross: false }
  const repo = r.repo
  excludeScratch(repo)
  const arch = archPath(repo, configOf(repo).architecture)
  const adrDir = `${path.posix.dirname(arch)}/adr`
  const adrs = existsSync(adrDir) ? readdirSync(adrDir).filter((n) => n.endsWith('.md')).sort().map((n) => `${adrDir}/${n}`) : []
  return { ctx: { ...c, repo, settings: settingsOf(repo, c.dir), arch, adrs }, cross: true }
}
// Why a crew in another repo cannot start on the path it would take: it runs only as a Workflow crew, because the project manager
// path and a direct crew start their agents' worktrees from the session's own checkout.
const CROSS_PATH = 'it works in another repo of the workspace, which only a Workflow crew can do: give it process full (not solo or lean) and ## Engine workflow, and run start without --no-workflow'
const NEED_TRANSCRIPT = 'start needs --transcript T (a Workflow run dir; the runs root is its parent) to read the runs of this session'

// A ## UX section that says UX is off: starts with none, no, off, or "ux: false" (also "ux: no" / "ux: off").
export const uxSaysOff = (uxText: string): boolean => /^(?:none|no|off|ux\s*[:=]\s*(?:false|no|off|none))(?![\w-])/i.test(uxText.trim())
// plan.json ux false wins over any ## UX section; plan.json ux true is on; otherwise a non-empty ## UX section that is not off.
export function uxOn(planUx: unknown, uxText: string): boolean {
  if (planUx === false) return false
  if (planUx === true) return true
  return uxText !== '' && !uxSaysOff(uxText)
}

// The UX spend at the PM's newest ruling at ux-review, <dir>/crews/<slug>/ux-ruling.json {spent, replan, ts}. A resume whose new
// answers hold one at ux-review records the crew's UX spend at that moment; stage.js then holds the UX spend to the larger of
// uxAllowance and that spend, so a crew stopped `BLOCKED: UX rework allowance spent` and resumed with a ruling, as the run skill
// says, gets one review that reads it, with no fix round. An answer to an ordinary ux-review QUESTION records the spend it was given
// at, which never raises the limit past uxAllowance. A ruling given before the crew's current honoured re-plan no longer counts.
const UX_RULING_FILE = (dir: string, slug: string): string => `${CREW_STATE(dir, slug)}/ux-ruling.json`
function saveUxRuling(dir: string, slug: string): void {
  mkdirSync(CREW_STATE(dir, slug), { recursive: true })
  writeJsonAtomic(UX_RULING_FILE(dir, slug), { spent: uxSpentOf(dir, slug), replan: honouredReplan(dir, slug) ?? null, ts: new Date().toISOString() })
}
export function uxRulingSpendOf(dir: string, slug: string): number | null {
  const v = readQuiet(UX_RULING_FILE(dir, slug))
  if (!isObj(v) || !Number.isInteger(v.spent) || (v.spent as number) < 0) return null
  return (v.replan ?? null) === (honouredReplan(dir, slug) ?? null) ? (v.spent as number) : null
}

// A crew entry for stage.js; `resume`, `tasks`, `done`, `answers` and `prior` are the restart facts (fresh start: null and empty).
// prior: [{at, branch, role?}], an earlier member branch per task whose commits the crew branch lacks (priorBranches).
// Per role, the larger next-free label number of two maps.
function mergeLabelFrom(a: Record<string, number>, b: Record<string, number>): Record<string, number> {
  const out = { ...a }
  for (const [role, n] of Object.entries(b)) out[role] = Math.max(out[role] ?? 1, n)
  return out
}
// {role: next free number} from the labels of the crew's agents in the given runs. A resume reads these as well as the report
// files, because finish files a run's reports only after it, so a run not yet recorded would otherwise have its labels reused.
function labelsOfRuns(runs: WfRun[], slug: string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const r of runs) for (const a of r.agents) {
    const p = parseLabel(a.label)
    if (p !== undefined && p.slug === slug) out[p.role] = Math.max(out[p.role] ?? 1, p.n + 1)
  }
  return out
}
function crewEntry(c: StartCtx, crew: Obj, wt: string, extra: { resume: string | null; tasks?: unknown[]; done?: string[]; answers?: unknown[]; prior?: { at: string; branch: string; role?: string }[]; runLabels?: Record<string, number>; checkout?: boolean }): Obj {
  const slug = String(crew.slug)
  const goalFile = `${c.dir}/goals/${slug}.md`
  const sections = goalSections(existsSync(goalFile) ? readFileSync(goalFile, 'utf8') : '')
  // The lean entry: no goal; scope and acceptanceTest only when the goal file lacks their section,
  // since stage.js then points members to goalFile for them
  const has = (h: string) => Object.hasOwn(sections, h)
  // the goal file is what crews read and the PM edits, so its `## Acceptance test` section wins over plan.json's acceptanceTest
  // (stageOut warns when the two differ); without the section, the plan's command goes in the entry so the prompts still print it
  const atInGoal = has('Acceptance test')
  // plan.json ux true, or a ## UX section that is not empty and does not start with none; either is enough
  const uxText = sections.UX ?? ''
  const ux = uxOn(crew.ux, uxText)
  // The first ## UX line that reads "Live page" as a whole word after an optional list
  // marker ("-", "*", "+" or "1." / "1)", then any run of spaces), trimmed, else null. "Live pages are not built" is no Live page line.
  const livePage = uxText.split(/\r?\n/).map((l) => l.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, '')).find((l) => /^Live page(?![\w-])/.test(l))?.trim() ?? null
  // start --model <role>=<model> reaches the ## Members entry of that role too, so stage.js needs no change
  const members = membersOf(sections.Members, goalFile).members
  for (const role of ['builder', 'tester'] as const) {
    const m = members[role]
    if (m !== undefined && c.models[role] !== undefined) members[role] = { ...m, model: c.models[role] }
  }
  // contract-025 section 5: a work type's profile can switch the stress test on, never off
  const profile = typeof crew.workType === 'string' ? profilesOf(configOf(c.repo)).profiles[crew.workType] : undefined
  return {
    slug, stage: crew.stage, goalFile, owns: crew.owns ?? [], ...(typeof crew.workType === 'string' ? { workType: crew.workType } : {}),
    ...(atInGoal ? {} : { acceptanceTest: crew.acceptanceTest ?? '' }),
    guarded: guardedOf({ dir: c.dir, slug, wt, target: c.settings.target, repo: c.repo }).tests,
    ownTests: (Array.isArray(crew.owns) ? crew.owns : []).filter((g: unknown): g is string => typeof g === 'string' && isTestPath(g)),
    highImpact: (sections['High-impact paths'] ?? '').split('\n').map((l) => l.replace(/^\s*[-*]\s*/, '').replace(/`/g, '').trim()).filter((l) => l !== '' && !/^none\.?$/i.test(l)),
    stressTest: /^(yes|true)\b/i.test(sections['Stress test'] ?? '') || profile?.stressTest === true, ...(has('Approved scope') ? {} : { scope: '' }), worktree: wt, branch: crewBranchOf(c.repo, slug),
    base: baseOf(wt, c.settings.target), head: gitOrFail(c.repo, ['rev-parse', `refs/heads/${crewBranchOf(c.repo, slug)}`]), architecture: c.arch, adrs: c.adrs, resume: extra.resume, tasks: extra.tasks ?? [], done: extra.done ?? [], answers: extra.answers ?? [], prior: extra.prior ?? [],
    spent: spentOf(c.dir, slug), uxSpent: uxSpentOf(c.dir, slug), uxRulingSpend: uxRulingSpendOf(c.dir, slug), labelFrom: mergeLabelFrom(labelFromOf(c.dir, slug), extra.runLabels ?? {}),
    ux, livePage, direction: directionOf(c.dir, slug), members,
    // the crew contract (the goal file's ## Contract section, '' when it has none): the builder brief quotes it and ends on a self-check against it
    contract: (sections.Contract ?? '').trim(),
    // the long-term costs the client already approved for this crew or its plan, only when there is one: QC reads them as approved scope
    ...((costs) => (costs.length > 0 ? { approvedCosts: costs } : {}))(approvedCosts(c.repo, c.dir, slug)),
    // a crew in another repo of the workspace, or a home-repo crew of a session that runs in the workspace folder: its repo and
    // target, so stage.js gives its members checkouts there (member-checkout) in place of Claude Code worktrees
    ...(extra.checkout === true ? { repo: c.repo, target: c.settings.target } : {}),
  }
}
// The refusal reason for a goal file whose `## Acceptance test` section is malformed (not exactly one fenced code block), else
// undefined. `factory check` refuses the same section with the same message, so the PM sees it before a crew runs.
export function acceptanceRefusal(goalFile: string): string | undefined {
  if (!existsSync(goalFile)) return undefined
  const r = acceptanceCommand(readFileSync(goalFile, 'utf8'))
  return typeof r === 'object' ? `goal file ${flat(goalFile)}: ${r.error}` : undefined
}
// A draft's `file` stays out of the stage args: QC's standardsLines hands QC every `file` of a used or read-only persona, and no Standards reach QC without the client's yes. The draft body is still inlined.
function withoutDraftFiles(personas: Obj): Obj {
  const out: Obj = {}
  for (const [n, p] of Object.entries(personas)) {
    if (isObj(p) && p.draft === true) { const { file: _file, ...rest } = p; out[n] = rest } else out[n] = p
  }
  return out
}

// Each persona draft the table lists gets one non-blocking client-question item `persona:<name>` (escalate dedupes a repeat, so a second start
// or another crew opens none; blockingFor stays empty, so no crew waits). The client's yes is typed and the PM then runs persona-install --item <item>.
// An item of this session for the ref that was resolved after the draft was written is the client's answer: it is not asked again. Returns the warnings of a failed open.
function draftQuestions(c: StartCtx, personas: Obj, entries: Obj[]): string[] {
  const out: string[] = []
  const session = path.posix.basename(flat(c.dir).replace(/\/+$/, ''))
  // with no one there to answer, a draft is a line in the run's report and never a request the client has to clear afterwards
  const unattended = existsSync(`${c.dir}/unattended.json`)
  for (const [name, p] of Object.entries(personas)) {
    if (!isObj(p) || p.draft !== true) continue
    if (unattended) {
      out.push(`persona draft ${name} (${flat(String(p.file))}): unattended run, so no install request was opened; its tasks run as general-purpose with the draft inlined. Name it once in the report`)
      continue
    }
    const ref = `persona:${name}`
    try {
      const wrote = statSync(String(p.file)).mtimeMs
      // a later open row for the ref from any session supersedes the item (personaInstallProof), so its yes no longer answers: ask again
      const rows = [...verifiedItems(c.repo).values()]
      const answered = rows.some((it, i) => it.open.ref === ref && it.resolve !== null && it.resolve.session === session && Date.parse(String(it.resolve.ts)) >= Math.floor(wrote) && !rows.slice(i + 1).some((o) => o.open.kind === it.open.kind && o.open.ref === ref))
      if (answered) continue
      escalate(c.repo, c.dir, {
        kind: 'client-question', title: `install persona ${name}`, ref, ownSession: true, crews: entries.map((e) => String(e.slug)),
        risk: `Standards of a persona become checks on every later diff; until you approve it, ${name} tasks run as general-purpose`, onYes: `The PM installs the persona ${name}, and its standards apply to later diffs`, onNo: `Tasks for ${name} keep running as general-purpose with the draft inlined`,
        detail: `The plan drafted the project persona ${name} (${flat(String(p.file))}). Until you approve it, its tasks run as general-purpose with the draft inlined, and no crew waits. Standards of a persona become checks on every later diff. To install it, approve this item on its question card (or, in a terminal, type /ankur:inbox approve <this id> <code>); the PM then runs factory persona-install --from ${flat(path.dirname(String(p.file)))} --dir ${flat(c.dir)} --item <this id>.`,
      })
    } catch (e) {
      out.push(`persona draft ${name}: the client-question item could not be opened (${(e as Error).message}); its tasks still run as general-purpose with the draft inlined`)
    }
  }
  return out
}
// whether the repo's ankur.json lists static checks: true for any value but an absent key or an empty list, so a malformed list
// still reaches the static-check command, which refuses it, and never passes as no gate
function staticConfigured(repo: string): boolean {
  const v = configOf(repo).staticChecks
  return v !== undefined && !(Array.isArray(v) && v.length === 0)
}
// The command that runs the project's test files given as arguments, as the stage arg `testRunner`: the one the green check itself
// uses (runnerOf: targetedTests.runner, else `node --test` when package.json's test script uses it). The key is absent when the
// project names none, and the member and planner briefs then name no tool.
function testRunnerArg(repo: string): Obj {
  const t = configOf(repo).targetedTests
  const runner = runnerOf(isObj(t) ? (t as TestsConfig) : {}, packageTestOf(repo))
  return runner === null ? {} : { testRunner: runner }
}
// The stage args that come from the repo a crew works in: the run's own repo, or a crew repo of the workspace.
function repoArgsOf(repo: string, dir: string, target: string, personas: Obj): Obj {
  return { repo, target, uxAllowance: intOr(configOf(repo).uxAllowance, 1, 0), personas: withoutDraftFiles(personas), ...docKeysOf(repo), ...knowledgeArgsOf(repo, true), staticChecks: staticConfigured(repo), ...testRunnerArg(repo) }
}
// The stage args of crew entry `e` alone: a crew in another repo takes that repo's args (repoArgsOf), so its Workflow runs there.
function crewOnlyArgs(ankur: Obj, e: Obj): Obj {
  if (typeof e.repo !== 'string' || e.repo === ankur.repo) return { ...ankur, crews: [e] }
  // stage.js resolves a relative dir against args.ankur.repo, which here is the crew repo, so the run dir goes in absolute
  const dir = path.isAbsolute(String(ankur.dir)) ? ankur.dir : flat(path.resolve(String(ankur.repo), String(ankur.dir)))
  return { ...ankur, dir, ...repoArgsOf(e.repo, ankur.dir, String(e.target), buildPersonas(e.repo, ankur.dir).personas), crews: [e] }
}
const isCross = (e: unknown): boolean => isObj(e) && typeof e.repo === 'string' && e.repo !== ''
function stageOut(c: StartCtx, entries: Obj[], projectManagers: Obj[], refused: Obj[], stale: Obj[], unfinished: Obj[], held: Obj[] = [], direct: Obj[] = []): Obj {
  const w = loadWarned(c.dir)
  const found = buildPersonas(c.repo, c.dir)
  // a crew in another repo runs with that repo's personas (crewOnlyArgs), so their faults and fallbacks are named too
  const crewRepoWarnings = [...new Set(entries.filter(isCross).map((e) => String(e.repo)))].filter((r) => r !== c.repo).flatMap((r) => buildPersonas(r, c.dir).warnings)
  const warnings = [...stressWarnings(c, [...entries, ...projectManagers].map((e) => String(e.slug)), w), ...roleWarnings(c, entries, w, found.personas), ...memberWarnings(c, entries), ...found.warnings, ...crewRepoWarnings, ...draftQuestions(c, found.personas, entries)]
  saveWarned(c.dir, w)
  const ankur: Obj = { kind: 'stage', platform: process.platform, dir: c.dir, ...repoArgsOf(c.repo, c.dir, c.settings.target, found.personas), plugin: PLUGIN, reworkAllowance: intOr(c.plan.reworkAllowance, 1, 0), roles: c.roles, scriptPath: c.scriptPath, crews: entries, ...(typeof c.plan.approvedAt === 'string' ? { approvedAt: c.plan.approvedAt } : {}) }
  // one crew, in another repo: the whole output is that crew's, so the args are its repo's however the PM passes them
  return {
    ankur: entries.length === 1 && isCross(entries[0]) ? crewOnlyArgs(ankur, entries[0] as Obj) : ankur,
    held, projectManagers, ...(direct.length > 0 ? { direct } : {}), refused, stale, unfinished, warnings,
  }
}

// The crew's member worktrees, found by their branch names worktree-<run id>-<n> for the crew's runs,
// whose directory is gone (with no runs, any worktree-*-<n> branch forked from the crew branch). When any is, a decision line names them and `git worktree prune` drops their registrations.
function missingWorktrees(c: StartCtx, slug: string, runs: WfRun[]): { branch: string; worktree: string }[] {
  const ids = new Set(runs.map((r) => r.id))
  // With no runs (merge-ready without --transcript) a member branch is the crew's when it shares a commit with ankur-<slug>
  // that the target lacks: a member branch forks from the crew head, and another crew's forks from its own branch.
  const crews = (branch: string): boolean => {
    const mb = run(c.repo, ['merge-base', branch, crewBranchOf(c.repo, slug)])
    return mb.status === 0 && run(c.repo, ['merge-base', '--is-ancestor', mb.out.trim(), c.settings.target]).status === 1
  }
  const out: { branch: string; worktree: string }[] = []
  const list = run(c.repo, ['worktree', 'list', '--porcelain'])
  if (list.status !== 0) return out
  let wtPath: string | undefined
  for (const line of list.out.split('\n')) {
    if (line.startsWith('worktree ')) wtPath = line.slice('worktree '.length)
    else if (line.startsWith('branch refs/heads/') && wtPath !== undefined) {
      const branch = line.slice('branch refs/heads/'.length)
      const m = /^worktree-(.+)-(\d+)$/.exec(branch)
      if (m !== null && !existsSync(wtPath) && (runs.length === 0 ? crews(branch) : ids.has(m[1] as string))) out.push({ branch, worktree: flat(wtPath) })
    }
  }
  if (out.length > 0) {
    appendDecision(c.dir, `crew ${slug}: member worktree(s) gone before the resume: ${out.map((w) => `${w.branch} (${w.worktree})`).join(', ')} | ran git worktree prune so a recreated member worktree is not refused; the branches stay`)
    run(c.repo, ['worktree', 'prune'])
  }
  return out
}

// The newest `<slug>-ux*` agent result of the crew's runs (highest label number, later run on a tie) whose
// first non-empty line, after unbannered, is UX: DIRECTION, as {label, text} trimmed as directionOf trims it; null when none.
function runDirectionOf(runs: WfRun[], slug: string): { label: string; text: string } | null {
  let best: { n: number; label: string; text: string } | undefined
  for (const wfRun of runs) {
    for (const a of wfRun.agents) {
      const p = parseLabel(a.label)
      if (p === undefined || p.slug !== slug || p.role !== 'ux' || !a.hasResult || typeof a.result !== 'string') continue
      if (!/^UX: DIRECTION\b/.test(firstLine(a.result))) continue
      if (best === undefined || p.n >= best.n) best = { n: p.n, label: a.label, text: unbannered(a.result.replace(/^﻿/, '').replace(/\r/g, '')).trim() }
    }
  }
  return best === undefined ? null : { label: best.label, text: best.text }
}
type CrewState = { kind: 'none' } | { kind: 'unfinished'; run: string | null } | { kind: 'returned' } | { kind: 'live' } | { kind: 'stale'; since: string }
// The state of a running workflow crew, read from files; `none` when rule 1 fails.
// runs undefined means no --transcript was given: nothing can be read, so the crew fails closed as unfinished.
function crewState(dir: string, crew: Obj, runs: WfRun[] | undefined, events: Obj[], now: number): CrewState {
  const slug = String(crew.slug)
  const spawn = factorySpawned(dir, slug)
  if (crew.status !== 'running' || spawn === undefined) return { kind: 'none' }
  if (runs === undefined) return { kind: 'unfinished', run: null }
  const holding = crewRunsOf(runs, slug)
  const newest = holding[holding.length - 1]
  if (newest !== undefined) {
    if (!events.some((e) => e.event === 'spawn' && e.crew === slug && e.by === `workflow:${newest.id}`)) return { kind: 'unfinished', run: newest.id }
    if (!events.some((e) => e.event === 'incomplete' && e.crew === slug && e.run === newest.id)) return { kind: 'returned' }
  }
  if (isLive(String(spawn.ts), newest?.dir, now)) return { kind: 'live' }
  return { kind: 'stale', since: String(spawn.ts) }
}

// The tasks of the highest-numbered `<slug>-planner*` result over the crew's runs, and the index of the run that holds it
// (0 when none does). labelFrom numbers labels on across runs, so the highest is the newest plan; on a tie the later run wins.
function plannerTasks(runs: WfRun[], slug: string): { tasks: unknown[]; from: number } {
  let best = 0
  let out = { tasks: [] as unknown[], from: 0 }
  runs.forEach((wfRun, i) => {
    for (const a of wfRun.agents) {
      const p = parseLabel(a.label)
      if (p === undefined || p.slug !== slug || p.role !== 'planner' || !a.hasResult || p.n < best) continue
      let r = a.result
      if (typeof r === 'string') {
        try {
          r = JSON.parse(r)
        } catch {
          continue
        }
      }
      if (isObj(r) && Array.isArray(r.tasks)) {
        best = p.n
        out = { tasks: r.tasks, from: i }
      }
    }
  })
  return out
}
// Names of the tasks whose member result is DONE and whose branch is an ancestor of the crew branch or has every commit
// patch-id-matched on it (git decides, not the report), over the given runs: a task done in an earlier run, and passed in `done`
// to a later one that never re-ran it, stays done. The name is the prompt's Task line, else result.task minus a leading `<slug>: `.
// A result whose marker isn't DONE (nor CHECKPOINT) counts too, when its branch has commits of its own and the crew branch
// holds them all (as above). A branch's own commits are those not on `target` and not behind its fork point, the newest commit
// of the crew branch's first-parent line it contains: a fresh member branch (one that only points at a crew head, old or
// current) has none, though it is an ancestor. When that count is 0, commits the branch's reflog shows were made on it count:
// a hand `git merge` that fast-forwards puts them on the first-parent line. When the branch holds no commit of
// that line (the crew branch was rewritten after the member forked), the reflog count is the only count.
function doneTasks(runs: WfRun[], slug: string, wt: string, target: string): string[] {
  const crewBranch = path.basename(wt) // the crew worktree's dir is named like its branch: ankur-<slug>, or truss-<slug> from an older run // ankur-allow-truss
  const { ownCommits, picked } = memberGit(slug, wt, target)
  const done: string[] = []
  // runs come oldest first and a run's agents in start order, so the last result of a task is its newest
  const agents = runs.flatMap((r) => r.agents)
  const names = agents.map((a) => memberTaskOf(a, slug))
  const newest = new Map<string, number>()
  names.forEach((n, i) => {
    const r = agents[i]?.result
    if (n !== undefined && isObj(r) && typeof r.branch === 'string') newest.set(n, i)
  })
  for (const [i, a] of agents.entries()) {
    const r = a.result
    const name = names[i]
    if (name === undefined || !isObj(r) || typeof r.branch !== 'string') continue
    if (done.includes(name)) continue
    // Only a task's newest result decides: an older merged DONE or hand-merged BLOCKED branch never hides a newer
    // result that stopped (or was never merged) on another branch.
    if (newest.get(name) !== i) continue
    // A CHECKPOINT says the member stopped with work left, so its merged commits are partial and never make the task done.
    if (r.marker === 'CHECKPOINT' || (r.marker !== 'DONE' && ownCommits(r.branch) === 0)) continue
    if (run(wt, ['merge-base', '--is-ancestor', r.branch, crewBranch]).status === 0 || picked(r.branch)) done.push(name)
  }
  return done
}

// The member's task name: the prompt's Task line, else result.task minus a leading `<slug>: `; undefined for another crew's agent
// or a result with no task. A fix member's name is its `fix, <what>` Task line.
function memberTaskOf(a: RunAgent, slug: string): string | undefined {
  const r = a.result
  if (parseLabel(a.label)?.slug !== slug || !isObj(r) || typeof r.task !== 'string') return undefined
  return promptTask(a.transcript) ?? (r.task.startsWith(`${slug}: `) ? r.task.slice(slug.length + 2) : r.task)
}

// The earlier member branches a resumed crew's members must merge (stage.js firstStep): for each task (or `fix, <what>`) not in
// `done`, the branch of its newest result when that result is not DONE (QUESTION, BLOCKED, PROPOSAL or CHECKPOINT), the branch has
// commits of its own, and the crew branch holds neither the branch nor a patch-id match of every commit on it. A resumed member
// forks from the session checkout, not from that branch, so without the merge those commits are lost.
function priorBranches(runs: WfRun[], slug: string, wt: string, target: string, done: string[]): { at: string; branch: string; role?: string }[] {
  const crewBranch = path.basename(wt)
  const { ownCommits, picked } = memberGit(slug, wt, target)
  const newest = new Map<string, Obj>()
  // the role the engine started that member with, from its label: the stage hands it to integrate
  const roleOf = new Map<string, string>()
  for (const a of runs.flatMap((r) => r.agents)) {
    const name = memberTaskOf(a, slug)
    if (name !== undefined && isObj(a.result)) {
      newest.set(name, a.result)
      roleOf.set(name, parseLabel(a.label)?.role ?? '')
    }
  }
  const out: { at: string; branch: string; role?: string }[] = []
  for (const [at, r] of newest) {
    const branch = r.branch
    if (done.includes(at) || r.marker === 'DONE' || typeof branch !== 'string' || branch === '' || branch === crewBranch) continue
    if (run(wt, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).status !== 0) continue
    if (ownCommits(branch) === 0) continue
    if (run(wt, ['merge-base', '--is-ancestor', branch, crewBranch]).status === 0 || picked(branch)) continue
    const role = roleOf.get(at) ?? ''
    out.push({ at, branch, ...(['tester', 'builder', 'writer'].includes(role) ? { role } : {}) })
  }
  return out
}

// git facts about a crew's member branches. ownCommits: the commits the member made on its branch (see doneTasks). picked: every
// commit the branch has over the crew branch is patch-id-matched on it (git cherry).
function memberGit(slug: string, wt: string, target: string): { ownCommits: (branch: string) => number; picked: (branch: string) => boolean } {
  const crewBranch = path.basename(wt)
  const lines = (args: string[]): string[] | undefined => {
    const x = run(wt, args)
    return x.status === 0 ? x.out.split('\n').filter((l) => l.trim() !== '') : undefined
  }
  const picked = (branch: string): boolean => {
    const c = run(wt, ['cherry', crewBranch, branch])
    return c.status === 0 && c.out.split('\n').filter((l) => l.trim() !== '').every((l) => l.startsWith('-'))
  }
  const ownCommits = (branch: string): number => {
    const reach = lines(['rev-list', branch, '--not', target])
    const spine = lines(['rev-list', '--first-parent', crewBranch, '--not', target])
    if (reach === undefined || spine === undefined) return 0
    const inBranch = new Set(reach)
    // The branch's reflog tells a member's own commits apart: a commit the member made on it (commit, cherry-pick, revert)
    // that the branch still reaches and `target` lacks is its own; a creation or a fast-forward onto a crew head is not.
    // A missing reflog counts 0, so the task re-runs. A `rebase (finish): refs/heads/<b> onto <onto>`
    // entry whose sha the branch still reaches counts the commits in `<onto>..<sha>` that the branch reaches and `target`
    // lacks: the member's rebased own commits, which a fast-forward of the crew branch puts on its first-parent line.
    const made = (): number => {
      const own = new Set<string>()
      for (const l of lines(['log', '-g', '--format=%H %gs', `refs/heads/${branch}`]) ?? []) {
        const sha = l.split(' ')[0] as string
        if (!inBranch.has(sha)) continue
        if (/^[0-9a-f]+ (commit|cherry-pick|revert)\b/.test(l)) own.add(sha)
        const reb = /^[0-9a-f]+ rebase(?: -[a-z]+)? \(finish\): \S+ onto ([0-9a-f]+)\s*$/.exec(l)
        if (reb !== null) for (const s of lines(['rev-list', sha, '--not', reb[1] as string, target]) ?? []) if (inBranch.has(s)) own.add(s)
      }
      return own.size
    }
    const fork = spine.find((s) => inBranch.has(s))
    // No first-parent crew commit in the branch means the crew branch was rewritten after the member forked,
    // so `reach` still holds the old crew commits; a fresh branch left on the old crew head would count them. The reflog decides.
    if (fork === undefined) return made()
    const behind = lines(['rev-list', branch, '--not', target, fork])?.length ?? 0
    if (behind > 0) return behind
    // A fork-point count of 0 can be a hand merge that fast-forwarded the crew branch onto the member's own tip, so the
    // member's commits sit on the first-parent line; the reflog decides here too.
    return made()
  }
  return { ownCommits, picked }
}

// start --slug S --resume answers|merge-ready|stale: one crew entry, or a refusal {slug, why}.
/** The ids of plan.goals rows whose approvedAt is null; the top-level goal `run` is never one. */
function unapprovedGoals(plan: Obj): Set<string> {
  const goals: unknown[] = Array.isArray(plan.goals) ? plan.goals : []
  return new Set(goals.filter((g): g is Obj => isObj(g) && g.approvedAt === null && typeof g.id === 'string' && g.id !== RUN_GOAL).map((g) => String(g.id)))
}

const isDirect = (crew: Obj): boolean => crew.process === 'solo' || crew.process === 'lean'

function cmdStartResume(f: Flags, home: StartCtx, slug: string, kind: string): Obj {
  // a crew in another repo resumes in that repo; every git step below runs there
  const found = home.plan.crews.find((x: unknown) => isObj(x) && x.slug === slug)
  const where = found === undefined ? { ctx: home, cross: false } : crewStartCtx(home, found)
  if ('error' in where) throw refuse({ slug, why: where.error })
  const c = where.ctx
  // a home-repo crew resumed in a session that runs in the workspace folder: its members take member-checkouts, as a crew in
  // another repo's do (a direct crew is refused below, and a project manager path crew was never spawned by the factory)
  const checkout = where.cross || workspaceSessionOf(home.repo) !== undefined
  if (kind === 'lint') throw usage('--resume lint is retired: the knowledge lint no longer blocks a merge, so run `finish` (or `land`) instead')
  if (!['answers', 'merge-ready', 'stale'].includes(kind)) throw usage(`--resume needs answers, merge-ready or stale, got ${kind}`)
  // A solo or lean crew runs direct and merges with land, so it is never resumed (before any flag check)
  const direct = c.plan.crews.find((x: unknown) => isObj(x) && x.slug === slug && isDirect(x))
  if (direct !== undefined && c.settings.merge !== 'single') throw refuse({ slug, why: `${slug} is a ${String(direct.process)} crew; it runs direct, so merge it with land` })
  const transcript = str(f, 'transcript') ?? ''
  if ((kind === 'answers' || kind === 'stale') && transcript === '') throw usage(`--resume ${kind} needs --transcript T: ${NEED_TRANSCRIPT}`)
  let answers: unknown[] = []
  if (kind === 'answers') {
    const a = readJson(need(f, 'answers'))
    if (!Array.isArray(a) || !a.every((x) => isObj(x) && typeof x.at === 'string' && typeof x.text === 'string')) throw usage('--answers must be a JSON array of {"at","text"} (and an optional "role")')
    // 0.32.0: an answer ordering a test change carries "role": "tester", so a test-writer builds it before the stopped task reruns
    const bad = a.find((x) => isObj(x) && x.role !== undefined && x.role !== 'tester')
    if (bad !== undefined) throw usage(`--answers: the answer at ${String((bad as Obj).at)} has role ${JSON.stringify((bad as Obj).role)}; role must be "tester" or absent`)
    answers = a
  }
  const crew = c.plan.crews.find((x: unknown) => isObj(x) && x.slug === slug)
  // A crew of an unapproved goal is never resumed
  if (crew !== undefined && unapprovedGoals(c.plan).has(goalOf(crew))) throw refuse({ slug, why: `its goal ${goalOf(crew)} is not approved (approvedAt is null)` })
  if (crew === undefined || crew.status !== 'running' || factorySpawned(c.dir, slug) === undefined) throw refuse({ slug, why: kind === 'stale' ? 'not stale' : 'not restartable' })
  // A scope answer resumes a stop that named files outside the crew's owns: refuse until owns cover them, before the lease, the
  // worktree sync and the answers store. start never writes owns; the printed owns-extend commands do.
  const wtDir = crewWorktree(c.repo, slug)
  if (kind === 'answers' && answers.some((x) => isObj(x) && x.at === 'scope') && existsSync(wtDir)) {
    const { outside } = ownsOutside({ dir: c.dir, repo: c.repo, slug, wt: wtDir, target: c.settings.target })
    if (outside.length > 0) {
      // a name with a glob character would extend owns past that one file, so it gets no command
      const globby = (file: string): boolean => /[*?[\]{}()!\\]/.test(file)
      const cmds = outside.filter((file) => !globby(file)).map((file) => `node ${shellWord(PLUGIN)}/bin/factory.ts owns-extend --dir ${shellWord(c.dir)} --slug ${shellWord(slug)} --glob ${shellWord(file)} --reason "client approved the scope stop"`)
      const byHand = outside.filter(globby)
      const hand = byHand.length === 0 ? '' : `\nNo command is printed for ${byHand.join(', ')}: its name holds a glob character. Extend owns by hand with owns-extend and the literal path.`
      throw new CliError(2, { error: `scope resume refused: ${slug} owns do not cover ${outside.join(', ')}. To approve, run each command below, then resume again.${cmds.length > 0 ? `\n${cmds.join('\n')}` : ''}${hand}\nTo refuse, answer at the task that wrote the file and order the revert.` })
    }
  }
  // tasks and done are rebuilt from every run of the crew in the runs root (T's parent), T included, not from T alone:
  // a resumed run that took saved tasks has no planner result, and its done list holds tasks no member of it ran.
  let runs: WfRun[] = []
  if (kind === 'stale') {
    const all = runsNextTo(transcript)
    const st = crewState(c.dir, crew, all, eventsOf(c.dir), Date.now())
    if (st.kind === 'returned' || st.kind === 'none') throw refuse({ slug, why: 'not stale' })
    if (st.kind === 'unfinished') throw refuse({ slug, why: 'run not finished' })
    if (st.kind === 'live') throw refuse({ slug, why: 'run may be live' })
    runs = crewRunsOf(all, slug)
  } else if (transcript !== '') {
    // answers, and merge-ready given --transcript (whose runs only find member worktrees and the direction; it rebuilds nothing)
    const t = runOf(transcript)
    const all = runsNextTo(transcript)
    runs = crewRunsOf(all.some((r) => r.id === t.id) ? all : [...all, t], slug)
  }
  // An answer at a step after red needs the red record, as mergeCrew does; an answer at red itself does not.
  if (kind === 'answers' && answers.length > 0 && !answers.some((x) => isObj(x) && x.at === 'red')) {
    const red = redRecord(c.dir, slug)
    if (red === undefined || !Number.isInteger(red.exit) || red.exit === 0) throw refuse({ slug, why: 'no red record: the lowest-numbered checks file is missing or has exit 0, so an answer after red has nothing to resume' })
  }
  // The same ## Members check as a fresh start, before the worktree and the entry
  const goalFile = `${c.dir}/goals/${slug}.md`
  const membersDeny = membersOf(goalSections(existsSync(goalFile) ? readFileSync(goalFile, 'utf8') : '').Members, goalFile).refuse
  if (membersDeny !== undefined) return stageOut(c, [], [], [{ slug, reason: membersDeny }], [], [])
  const atDeny = acceptanceRefusal(goalFile)
  if (atDeny !== undefined) return stageOut(c, [], [], [{ slug, reason: atDeny }], [], [])
  // one finisher per crew; a live finisher lease refuses the resume
  const lease = takeLease(c.dir, `finisher-${slug}`)
  if (lease === null) throw refuse({ slug, why: 'finisher live' })
  try {
    const made = ensureWorktree(c.repo, slug, c.settings.target)
    const wt = made.wt
    // the project's worktree setup, on a new worktree or one whose setup never succeeded; a failure refuses the resume
    const setupDeny = crewSetupRefusal(c.dir, c.repo, slug, wt, made.created)
    if (setupDeny !== undefined) return stageOut(c, [], [], [setupDeny], [], [])
    // the crew branch head before the sync, so stage.js knows whether the sync moved it
    const headBefore = gitOrFail(c.repo, ['rev-parse', `refs/heads/${crewBranchOf(c.repo, slug)}`])
    // the target goes into the crew branch as cmdSync does; a conflict is aborted (the worktree stays clean) and stage.js re-syncs it to the resolver
    let syncConflicts: string[] | undefined
    // An operation left unconcluded in the worktree (the resolver's merge, partly or fully resolved) is never merged
    // into or aborted; its unmerged paths (none when all are staged) go to the resolver as the sync conflicts, which concludes it
    const pending = operationInProgress(wt)
    if (pending !== undefined) syncConflicts = run(wt, ['diff', '--name-only', '--diff-filter=U']).out.split('\n').filter(Boolean)
    else try {
      syncTarget({ dir: c.dir, repo: c.repo, slug, wt, target: c.settings.target })
    } catch (e) {
      if (!(e instanceof CliError) || e.code !== 1 || !Array.isArray(e.body.conflicts)) throw e
      syncConflicts = e.body.conflicts as string[]
      run(wt, ['merge', '--abort'])
    }
    // A stale crew whose branch has no commit beyond the base starts from step 1.
    const noWork = kind === 'stale' && Number(run(wt, ['rev-list', '--count', `${baseOf(wt, c.settings.target)}..HEAD`]).out) === 0
    const rebuild = kind !== 'merge-ready' && !noWork
    // done counts only from the run of the chosen plan on, so a re-split's task names never match an older plan's members
    const plan = rebuild ? plannerTasks(runs, slug) : { tasks: [], from: 0 }
    // 0.29.0 item 5: every earlier ruling still unbuilt rides along, so a PM's new answers file never drops one
    // 0.31.0 item 6: the new answers come first and their count goes on the entry, so stage.js builds a new ruling at qc once
    const fresh = answers.length
    // bug J: --withdraw-answers carries no stored ruling, so the crew's answers and the store are exactly the fresh ones
    answers = f['withdraw-answers'] === true ? (answers as Answer[]).map((a) => ({ at: a.at, text: a.text, ...(a.role === 'tester' ? { role: 'tester' as const } : {}) })) : carriedAnswers(c.dir, slug, answers as Answer[], runs, plan.from, wt, c.settings.target, rebuild)
    const done = rebuild ? doneTasks(runs.slice(plan.from), slug, wt, c.settings.target).filter((t) => !answers.some((x) => isObj(x) && x.at === t)) : []
    // A done task never runs again, so its entry keeps only what stage.js checks and orders by. Review 3: and the
    // brief and persona when present, because a main-session change or an answer can still rerun the task, and a rerun needs both.
    const tasks = plan.tasks.map((t: unknown) => (isObj(t) && done.includes(String(t.name)) ? { name: t.name, role: t.role, effort: t.effort, files: t.files, after: t.after, ...(typeof t.brief === 'string' ? { brief: t.brief } : {}), ...(typeof t.persona === 'string' && t.persona !== '' ? { persona: t.persona } : {}) } : t))
    // answers and stale: an earlier member's stopped branch whose commits the crew branch lacks, so its resumed successor merges it
    const prior = rebuild ? priorBranches(runs.slice(plan.from), slug, wt, c.settings.target, done) : []
    // a new ruling at ux-review records the UX spend it was given at, before the entry reads it (uxRulingSpendOf)
    if (kind === 'answers' && (answers.slice(0, fresh) as Answer[]).some((a) => a.at === 'ux-review')) saveUxRuling(c.dir, slug)
    const entry = crewEntry(c, crew, wt, { resume: kind, tasks, done, answers, prior, runLabels: labelsOfRuns(runs, slug), checkout })
    // review 2: what the crew's members reported before the restart (crew-learned) goes back in, so the knowledge step and QC still see
    // it; a result read earlier no longer holds for a crew that runs again
    entry.learned = learnedOf(c.dir, slug)
    // the QC follow-ups an earlier run of the crew found (crew-follow-ups) still ride on its result
    const followUps = followUpsOf(c.dir, slug)
    if (followUps.length) entry.followUps = followUps
    // what the crew judged before its stop (crew-judged): an answers or stale resume goes on with it; a merge-ready resume (a passed
    // crew sent back) starts clean, so its QC is round 1 of a new loop and never reads an old FAIL
    if (kind === 'merge-ready') clearJudged(c.dir, slug)
    else {
      const judged = judgedFor(c.dir, slug, wt, runs)
      if (judged !== undefined) entry.judged = judged
    }
    entry.headBefore = headBefore
    if (syncConflicts !== undefined) entry.syncConflicts = syncConflicts
    entry.freshAnswers = fresh
    // red passed in an earlier run and tasks were finished since: stage.js does not run the red check again for an answer at red
    if (done.length > 0 && metRedTimes(c.dir, slug).length > 0) entry.redPassed = true
    setCrewState(c.dir, slug, null)
    // A resume before `finish` has no ux report yet; the direction comes from the crew's agent results
    if (entry.direction === null) entry.direction = runDirectionOf(runs, slug)
    const missing = missingWorktrees(c, slug, runs)
    // The crew's first stress test report (label <slug>-stress, stage.js nextLabel :108-112): its ## Notes bullets, parsed as stage.js stressTest() :479 and sectionOf :466-473.
    const rtFile = `${c.dir}/reports/${slug}/${slug}-stress.md`
    if (existsSync(rtFile)) {
      let section: string | undefined
      entry.deferred = []
      for (const line of readFileSync(rtFile, 'utf8').replace(/^\uFEFF/, '').replace(/\r/g, '').split('\n')) {
        if (line.startsWith('## ')) section = line.trimEnd()
        else if (section === '## Notes' && line.startsWith('- ')) entry.deferred.push(line.slice(2))
      }
    }
    if (kind === 'stale') {
      appendEvent(c.dir, { event: 'spawn', crew: slug, agent: slug, agentId: null, type: 'workflow-crew', ...roleDefaults(c.roles, 'planner'), by: 'factory' })
      appendDecision(c.dir, `restarted stale workflow crew ${slug} | its stage.js run died; same worktree and branch; ${entry.spent} repair round(s) already spent`)
    }
    const out = stageOut(c, [entry], [], [], [], [])
    saveAnswers(c.dir, slug, answers as Answer[], runs)
    return missing.length > 0 ? { ...out, missingWorktrees: missing } : out
  } finally {
    releaseLease(c.dir, `finisher-${slug}`, lease.token)
  }
}

// The crew's kept QC state for a resume (crew-judged), with the report texts filled in from the crew's runs (the newest agent under the
// label that returned a result, else reports/<slug>/<label>.md). A lastQc whose head the crew branch no longer holds is dropped: its fix
// diff would mean nothing. The texts are data for the next QC and stress test; a missing one leaves the brief to name the findings only.
const JUDGED_TEXT_MAX = 60000
export function judgedFor(dir: string, slug: string, wt: string, runs: WfRun[]): Obj | undefined {
  const rec = judgedOf(dir, slug)
  if (rec === undefined) return undefined
  const textOf = (label: string): string | undefined => {
    for (let i = runs.length - 1; i >= 0; i--) {
      const run = runs[i] as WfRun
      for (let k = run.agents.length - 1; k >= 0; k--) {
        const a = run.agents[k] as RunAgent
        if (a.label !== label || !a.hasResult) continue
        const r = a.result
        // a QC's typed answer has no text of its own: it is rendered here as the record step files it (qc-report.ts)
        const t = typeof r === 'string' ? r : parseLabel(label)?.role === 'qc' ? qcReportText(r) : isObj(r) && typeof r.report === 'string' ? r.report : undefined
        if (t !== undefined && t.trim() !== '') return t.slice(0, JUDGED_TEXT_MAX)
      }
    }
    const file = `${dir}/reports/${slug}/${label}.md`
    return existsSync(file) ? readFileSync(file, 'utf8').slice(0, JUDGED_TEXT_MAX) : undefined
  }
  const out: Obj = { ...rec }
  if (isObj(rec.lastQc)) {
    const q = rec.lastQc
    if (run(wt, ['merge-base', '--is-ancestor', String(q.head), 'HEAD']).status !== 0) delete out.lastQc
    else {
      const text = textOf(String(q.label))
      out.lastQc = { ...q, ...(text !== undefined ? { text } : {}) }
    }
  }
  if (isObj(rec.stress)) {
    const text = textOf(String(rec.stress.label))
    if (text !== undefined) out.stress = { ...rec.stress, text }
  }
  return Object.keys(out).length ? out : undefined
}

// 0.29.0 item 5: the crew's answers store, <dir>/crews/<slug>/answers.json. Each row is one ruling {at, text} plus `after`, the
// id of the crew's newest Workflow run when the ruling was given (null when the resume had no runs), and `ts`.
type Answer = { at: string; text: string; role?: 'tester' }
type StoredAnswer = Answer & { after: string | null; ts: string }
const ANSWERS_FILE = (dir: string, slug: string): string => `${CREW_STATE(dir, slug)}/answers.json`
const sameAnswer = (a: Answer, b: Answer): boolean => a.at === b.at && a.text === b.text && a.role === b.role
function storedAnswers(dir: string, slug: string): StoredAnswer[] {
  const v = readQuiet(ANSWERS_FILE(dir, slug))
  return Array.isArray(v) ? v.filter((x): x is StoredAnswer => isObj(x) && typeof x.at === 'string' && typeof x.text === 'string').map((x) => ({ at: x.at, text: x.text, ...(x.role === 'tester' ? { role: 'tester' as const } : {}), after: typeof x.after === 'string' ? x.after : null, ts: typeof x.ts === 'string' ? x.ts : '' })) : []
}

// The times (ms) of the crew's met red checks: check records (cmdCheck, <dir>/checks/<slug>-<n>.json) with expect red, a non-zero
// exit and no env verdict, as cmdCheck's own `ok` for red. A record holds no time of its own, so its file's mtime stands in: the
// record is written once (flag wx) when the check runs.
function metRedTimes(dir: string, slug: string): number[] {
  const d = `${dir}/checks`
  if (!existsSync(d)) return []
  const re = new RegExp(`^${slug.replace(/[^a-z0-9-]/g, '\\$&')}-\\d+\\.json$`)
  return readdirSync(d).filter((n) => re.test(n)).flatMap((n) => {
    const v = readQuiet(`${d}/${n}`)
    if (!isObj(v) || v.expect !== 'red' || !Number.isInteger(v.exit) || v.exit === 0 || v.env !== undefined) return []
    try {
      return [statSync(`${d}/${n}`).mtimeMs]
    } catch {
      return []
    }
  })
}

// The answers a resume hands stage.js: the new ones first, then each stored one that is still unbuilt and not repeated. A stored
// answer at a task name is built once a run that started after it finished that task (doneTasks over the runs after `after`); a
// built one is dropped, since re-sending it would re-run a finished task. A stored answer at red is spent once a red check met
// after it was given (metRedTimes later than its `ts`): an answer at red makes stage.js run the red check again (chain), so
// carrying it would re-run red on finished work at every later resume. Any other step answer (split, green, qc, a stress or UX
// step) is a standing ruling and always rides along. When `after` names no run of the crew, the answer counts as
// unbuilt: carrying a ruling twice costs one rerun, losing one costs a QC round.
function carriedAnswers(dir: string, slug: string, fresh: Answer[], runs: WfRun[], from: number, wt: string, target: string, rebuild: boolean): Answer[] {
  const out: Answer[] = fresh.map((a) => ({ at: a.at, text: a.text, ...(a.role === 'tester' ? { role: 'tester' as const } : {}) }))
  const taskNames = new Set(rebuild ? plannerTasks(runs, slug).tasks.filter(isObj).map((t: Obj) => String(t.name)) : [])
  const builtAfter = new Map<string, string[]>()
  let reds: number[] | undefined
  for (const a of storedAnswers(dir, slug)) {
    if (out.some((x) => sameAnswer(x, a))) continue
    if (a.at === 'red' && a.ts !== '') {
      const given = Date.parse(a.ts)
      reds ??= metRedTimes(dir, slug)
      if (Number.isFinite(given) && reds.some((t) => t > given)) continue
    }
    if (taskNames.has(a.at)) {
      const at = a.after === null ? -1 : runs.findIndex((r) => r.id === a.after)
      if (at >= 0) {
        const key = String(at)
        if (!builtAfter.has(key)) builtAfter.set(key, doneTasks(runs.slice(Math.max(from, at + 1)), slug, wt, target))
        if ((builtAfter.get(key) ?? []).includes(a.at)) continue
      }
    }
    out.push({ at: a.at, text: a.text, ...(a.role === 'tester' ? { role: 'tester' as const } : {}) })
  }
  return out
}

// Writes the answers this resume used back to the store: a row already stored keeps its `after` and `ts`, a new one gets the
// newest run's id. Rows a resume dropped as built are dropped from the store too.
function saveAnswers(dir: string, slug: string, used: Answer[], runs: WfRun[]): void {
  const old = storedAnswers(dir, slug)
  const newest = runs.length > 0 ? runs[runs.length - 1].id : null
  const now = new Date().toISOString()
  const rows: StoredAnswer[] = used.map((a) => old.find((o) => sameAnswer(o, a)) ?? { at: a.at, text: a.text, ...(a.role === 'tester' ? { role: 'tester' as const } : {}), after: newest, ts: now })
  if (rows.length === 0 && old.length === 0) return
  mkdirSync(CREW_STATE(dir, slug), { recursive: true })
  writeJsonAtomic(ANSWERS_FILE(dir, slug), rows)
}

// start, in every form (a stage, one crew, a resume): first the gates-live check (hooks-live.ts), which refuses inside a Claude
// Code session whose hooks are not live and changes nothing outside one; then the start itself. A start the client's override
// let through says so first among its warnings.
export function cmdStart(f: Flags): Obj {
  const gates = requireGatesLive(path.resolve(startDirOf(f)), 'start')
  const out = startCrews(f)
  if (gates.overridden && Array.isArray(out.warnings)) out.warnings = [overrideWarning(gates), ...out.warnings]
  return out
}
function startCrews(f: Flags): Obj {
  if (f['withdraw-answers'] !== undefined && (f['withdraw-answers'] !== true || str(f, 'answers') === undefined)) throw usage('start --withdraw-answers is a flag that needs --answers F (with --resume answers)')
  const dir = path.resolve(startDirOf(f))
  const repo = path.resolve(repoOf(f))
  useSessionStart(dir, str(f, 'transcript'))
  const roles = rolesWithTypes(PLUGIN, listOf(f, 'type'), configOf(repo).roles)
  const settings = settingsOf(repo, dir)
  const plan = loadPlan(dir)
  excludeScratch(repo)
  const scriptPath = scriptPathAuto(PLUGIN, 'stage.js', str(f, 'scripts-dir'), repo, dir)
  const arch = archPath(repo, plan.architecture)
  const adrDir = `${path.posix.dirname(arch)}/adr`
  const adrs = existsSync(adrDir) ? readdirSync(adrDir).filter((n) => n.endsWith('.md')).sort().map((n) => `${adrDir}/${n}`) : []
  const models = modelsOf(f, roles)
  const ctx: StartCtx = { dir, repo, roles, settings, plan, scriptPath, arch, adrs, models }
  const slugFlag = str(f, 'slug')
  const resumeFlag = str(f, 'resume')
  if (resumeFlag === undefined && slugFlag === undefined) reclaimOrphans(dir, repo, plan, settings.merge, f['no-workflow'] === true)
  if (resumeFlag !== undefined) {
    if (!slugFlag || !resumeFlag) throw usage('start --resume needs --slug S')
    return cmdStartResume(f, ctx, slugFlag, resumeFlag)
  }
  if (slugFlag === '') throw usage('start --slug needs a crew slug')
  // --slug S without --resume considers crew S only, with --stage optional (default next)
  const only = slugFlag
  const stageArg = only !== undefined ? (str(f, 'stage') ?? 'next') : need(f, 'stage')
  const noWorkflow = f['no-workflow'] === true
  // A crew whose goal is in plan.goals with approvedAt null is skipped: not started, refused, held or in goalNext
  const unapproved = unapprovedGoals(plan)
  const crews: Obj[] = plan.crews.filter(isObj).filter((c: Obj) => !unapproved.has(goalOf(c)))
  const picked = only === undefined ? undefined : plan.crews.find((c: Obj) => isObj(c) && c.slug === only)
  if (only !== undefined) {
    if (picked === undefined) throw refuse({ error: `start --slug ${only}: no crew ${only} in the plan` })
    if (unapproved.has(goalOf(picked))) throw refuse({ error: `start --slug ${only}: its goal ${goalOf(picked)} is not approved (approvedAt is null)` })
    if (picked.status === 'running') {
      // a PM resuming a crew that is already running gets a clear no-op, not an error
      return { noop: true, slug: only, note: `start --slug ${only}: the crew is already running; nothing started. To restart a dead run use start --slug ${only} --resume stale (or answers / merge-ready)`, entries: [], held: [], refused: [], ankur: { kind: 'noop', personas: withoutDraftFiles(buildPersonas(repo, dir).personas) } }
    }
    if (picked.status !== 'planned') throw refuse({ error:`start --slug ${only}: the crew is ${String(picked.status)}, not planned; a running crew restarts with --resume` })
  }
  const open =crews.filter((c) => c.status === 'planned' || c.status === 'running').map((c) => c.stage).filter((w) => typeof w === 'number')
  // A plan with a goals array gets per-goal stages; a plan without one takes the single global next stage, as before.
  const hasGoals = Array.isArray(plan.goals) && plan.goals.length > 0
  const goalNext = new Map<string, number>()
  for (const c of crews) {
    if ((c.status !== 'planned' && c.status !== 'running') || typeof c.stage !== 'number') continue
    const g = goalOf(c)
    goalNext.set(g, Math.min(goalNext.get(g) ?? Infinity, c.stage))
  }
  // A --stage N that only an unapproved goal has is refused as not the next stage of any goal, even
  // when no approved crew is open, so the goalNext check runs before the no-open-crew refusal.
  if (hasGoals && stageArg !== 'next' && ![...goalNext.values()].includes(Number(stageArg))) {
    throw refuse({ error: `stage ${stageArg} is not the next stage of any goal: ${[...goalNext].map(([g, w]) => `${g} ${w}`).join(', ') || 'none'}` })
  }
  if (open.length === 0) throw refuse({ error: 'no stage has a planned or running crew' })
  const next = Math.min(...open)
  if (!hasGoals && stageArg !== 'next' && Number(stageArg) !== next) throw refuse({ error: `stage ${stageArg} is not the next stage: ${next}` })
  const startsNow = (crew: Obj): boolean => (hasGoals ? goalNext.get(goalOf(crew)) === crew.stage && (stageArg === 'next' || Number(stageArg) === crew.stage) : crew.stage === next)
  if (picked !== undefined && !startsNow(picked)) {
    const at = hasGoals ? `its goal ${goalOf(picked)}'s next stage is ${goalNext.get(goalOf(picked)) ?? 'none'}` : `the next stage is ${next}`
    throw refuse({ error: `start --slug ${only}: the crew is in stage ${String(picked.stage)}, but ${at}${stageArg === 'next' ? '' : ` (--stage ${stageArg})`}` })
  }
  const cap = intOr(plan.maxParallelCrews, 4, 1)
  let slots = cap - crews.filter((c) => c.status === 'running').length
  const wasRunning = crews.filter((c) => c.status === 'running')
  const projectManagers: Obj[] = []
  const refused: Obj[] = []
  const entries: Obj[] = []
  const wsSession = workspaceSessionOf(repo)
  const held: Obj[] = []
  const direct: Obj[] = []
  const handOff: string[] = []
  for (const crew of picked === undefined ? crews : [picked]) {
    if (!startsNow(crew) || crew.status !== 'planned') continue
    // a picked crew is held with admission's reason rather than dropped: admission's parallelism is never above the cap,
    // so a full cap holds it there
    if (slots <= 0 && picked === undefined) break
    const missingGoal = `${dir}/goals/${String(crew.slug)}.md`
    if (!existsSync(missingGoal)) {
      refused.push({ slug: String(crew.slug), reason: `the goal file ${missingGoal} is missing` })
      continue
    }
    // the crew contract: a crew QC judges starts only with a valid ## Contract section in its goal file, so the planner,
    // tester, builder and QC all work to the bar the plan settled; the main session writes it from plan.json's contract
    // lines. The crew stays planned, so writing the section and running start again starts it.
    if (qcJudges(plan.version, crew)) {
      const contract = contractOf(readFileSync(missingGoal, 'utf8'))
      if (contract === undefined || 'error' in contract) {
        refused.push({ slug: String(crew.slug), reason: contract === undefined ? `the goal file ${missingGoal} has no ## Contract section; QC judges this crew, so copy its contract lines from plan.json into a ## Contract section and start again` : `the goal file ${missingGoal}: ${contract.error}` })
        continue
      }
    }
    const adm = heldOnBusy(() => admission(dir, repo, plan, crew, 'start', wasRunning.length + entries.length + projectManagers.length + direct.length))
    if (!adm.admitted) {
      held.push({ slug: String(crew.slug), why: adm.why })
      continue
    }
    const slug = String(crew.slug)
    const goalFile = `${dir}/goals/${slug}.md`
    const sections = goalSections(existsSync(goalFile) ? readFileSync(goalFile, 'utf8') : '')
    // the repo the crew works in: a `repo` that does not resolve, or a crew in another repo off the Workflow path, stays planned
    const where = crewStartCtx(ctx, crew)
    if ('error' in where) {
      refused.push({ slug, reason: where.error })
      continue
    }
    if (where.cross && ((isDirect(crew) && settings.merge !== 'single') || engineOf(sections, settings.merge, noWorkflow).engine !== 'workflow')) {
      refused.push({ slug, reason: CROSS_PATH })
      continue
    }
    // a crew of the home repo in a session that runs in a workspace folder: Claude Code can't make its agents' worktrees there. A
    // Workflow crew's members take member-checkouts instead (its entry carries the repo); the direct and project manager paths give
    // agents Claude Code worktrees, so those crews stay planned, and an inbox item asks for a session in the home repo
    if (!where.cross && wsSession !== undefined && ((isDirect(crew) && settings.merge !== 'single') || engineOf(sections, settings.merge, noWorkflow).engine !== 'workflow')) {
      refused.push({ slug, reason: workspaceSessionRefusal(wsSession, repo) })
      handOff.push(slug)
      continue
    }
    // A planned solo or lean crew runs direct; same planVerdict, no engine split, no ## Members check
    // Under merge single `land` refuses, so a solo or lean crew takes the project manager path like a full crew
    if (isDirect(crew) && settings.merge !== 'single') {
      const directVerdict = planVerdict(parsePlan(JSON.stringify(plan)) as any, slug)
      if (directVerdict !== undefined) {
        refused.push({ slug, reason: directVerdict.deny })
        continue
      }
      const claim = claimedWorktree(dir, repo, slug, settings.target)
      if (claim === undefined) continue // another start process claimed this crew first
      if ('refused' in claim) {
        refused.push(claim.refused)
        continue
      }
      const wt = claim.wt
      crew.status = 'running'
      appendDecision(dir, `started direct crew ${slug} (process ${String(crew.process)}) in stage ${crew.stage} | worktree ${path.basename(wt)} from ${settings.target}`)
      slots--
      direct.push({ slug, process: crew.process, qc: crew.process === 'lean' ? crew.qc === true : false, red: crew.process === 'lean' ? crew.red === true : false, worktree: wt, branch: path.basename(wt) })
      continue
    }
    const { engine, reason } = engineOf(sections, settings.merge, noWorkflow)
    if (engine === 'project-manager') {
      const projectManagerVerdict = hasGoals ? planVerdict(parsePlan(JSON.stringify(plan)) as any, slug) : undefined
      if (projectManagerVerdict !== undefined) {
        refused.push({ slug, reason: projectManagerVerdict.deny })
        continue
      }
      projectManagers.push({ slug, reason })
      // Record the crew as the project manager's, so a later start's reclaim does not take its by-hand running for a dead start's
      appendEvent(dir, { event: 'pm-crew', crew: slug, by: 'factory' })
      slots--
      continue
    }
    const verdict = planVerdict(parsePlan(JSON.stringify(plan)) as any, slug)
    if (verdict !== undefined) {
      refused.push({ slug, reason: verdict.deny })
      continue
    }
    // A ## Members line the workflow can't run refuses the crew before its worktree; the crew stays planned
    const membersDeny = membersOf(sections.Members, goalFile).refuse
    if (membersDeny !== undefined) {
      refused.push({ slug, reason: membersDeny })
      continue
    }
    const atDeny = acceptanceRefusal(goalFile)
    if (atDeny !== undefined) {
      refused.push({ slug, reason: atDeny })
      continue
    }
    const cc = where.ctx
    const claim = claimedWorktree(dir, cc.repo, slug, cc.settings.target)
    if (claim === undefined) continue // another start process claimed this crew first
    if ('refused' in claim) {
      refused.push(claim.refused)
      continue
    }
    const wt = claim.wt
    crew.status = 'running'
    appendEvent(dir, { event: 'spawn', crew: slug, agent: slug, agentId: null, type: 'workflow-crew', ...roleDefaults(roles, 'planner'), by: 'factory' })
    appendDecision(dir, `started workflow crew ${slug} in stage ${crew.stage}${goalOf(crew) === RUN_GOAL ? '' : ` of goal ${goalOf(crew)}`} | worktree ${path.basename(wt)} from ${cc.settings.target}${where.cross ? ` in ${cc.repo}` : ''}; the cap leaves ${slots - 1} slot(s)`)
    slots--
    // a fresh start of the crew keeps nothing an older run of the same slug judged
    clearJudged(ctx.dir, String(crew.slug))
    // the engine owns this crew from here: its role record begins at the crew's base, before any member runs
    openEngineRecord(ctx.dir, slug, baseOf(wt, cc.settings.target))
    entries.push(crewEntry(cc, crew, wt, { resume: null, checkout: where.cross || wsSession !== undefined }))
  }
  // Running workflow crews that were already running before this call. --transcript T names the runs root (its parent); without it nothing can be read.
  const transcript = str(f, 'transcript')
  const runs = transcript ? runsNextTo(transcript) : undefined
  const events = eventsOf(dir)
  const stale: Obj[] = []
  const unfinished: Obj[] = []
  for (const crew of wasRunning) {
    const st = crewState(dir, crew, runs, events, Date.now())
    if (st.kind === 'stale') stale.push({ slug: crew.slug, since: st.since })
    else if (st.kind === 'unfinished') unfinished.push({ slug: crew.slug, run: st.run })
  }
  const out = stageOut(ctx, entries, projectManagers, refused, stale, unfinished, held, direct)
  if (handOff.length > 0 && wsSession !== undefined) handOffItem(ctx, wsSession, handOff, refused, out)
  // a session that is no workspace session started crews of the run: the hand-off a workspace session asked for has happened, so
  // its item is done (a crew of the home repo the workspace session refused starts only from such a session)
  else if (wsSession === undefined && entries.length + projectManagers.length + direct.length > 0) closeHandOff(ctx, out)
  return out
}

// A home-repo crew that start refused in a workspace session (workspaceSessionRefusal) waits for a session started in the home repo,
// which nothing starts by itself. A blocking item (the blocked kind always blocks) asks the client for it, so the run does not sit idle
// unseen. It names no crew, so admission never holds the crews on it once that session runs start. It is raised once per run: any
// item with its ref, open or resolved, stops a second one, so a later start in the workspace session never re-opens what the client
// answered (an open one only gets the refused crews' item id). A failed open is a warning: the refusal still says what to do.
const handOffRef = (c: StartCtx): string => `workspace-session:${path.posix.basename(flat(c.dir).replace(/\/+$/, ''))}`
function handOffItem(c: StartCtx, ws: string, slugs: string[], refused: Obj[], out: Obj): void {
  const ref = handOffRef(c)
  try {
    const session = path.posix.basename(flat(c.dir).replace(/\/+$/, ''))
    const had = [...verifiedItems(c.repo)].find(([, it]) => it.open.kind === 'blocked' && it.open.ref === ref && it.open.session === session)
    if (had !== undefined) {
      if (had[1].resolve === null) for (const r of refused) if (slugs.includes(String(r.slug))) r.item = had[0]
      return
    }
    const esc = escalate(c.repo, c.dir, {
      kind: 'blocked', title: `start Claude Code in ${path.posix.basename(flat(c.repo))} for its crews`, ref, ownSession: true,
      risk: `Crews ${slugs.join(', ')} stay planned, and the run waits, until a Claude Code session started in ${flat(c.repo)} starts them`,
      onYes: `You start Claude Code in ${flat(c.repo)} and run /ankur:run there to go on with this run, then mark it done`,
      onNo: 'The crews stay planned until they are re-planned as process full with ## Engine workflow',
      detail: `This session runs in the workspace folder ${ws}, which is not a git repo. Crews ${slugs.join(', ')} of the home repo run direct or on the project manager path, whose agents take Claude Code worktrees from the session's checkout, so start refused them here. Start Claude Code in ${flat(c.repo)} and run /ankur:run there to go on with this run; its start of these crews marks this item done. Or have them re-planned as process full with ## Engine workflow, so this session can run them.`,
    })
    for (const r of refused) if (slugs.includes(String(r.slug))) r.item = esc.id
    if (!esc.deduped && esc.message !== undefined) out.warnings.push(esc.message)
  } catch (e) {
    out.warnings.push(`the inbox item asking for a session in ${flat(c.repo)} could not be opened (${(e as Error).message}); crews ${slugs.join(', ')} stay planned`)
  }
}
// The hand-off item's done row once a session that is no workspace session starts the run's crews. A failure is a warning only.
function closeHandOff(c: StartCtx, out: Obj): void {
  try {
    const ids = resolveByRef(c.repo, c.dir, 'blocked', handOffRef(c), `a session in ${flat(c.repo)} started the run's crews`)
    if (ids.length > 0) appendDecision(c.dir, `hand-off item ${ids.join(', ')} done | a session in ${flat(c.repo)} started the run's crews`)
  } catch (e) {
    out.warnings.push(`the hand-off inbox item could not be marked done (${(e as Error).message}); resolve it by hand`)
  }
}

// --args-file P (absolute): start writes its whole output to P, the same one line, and prints a short pointer instead,
// so the stage args never fill the PM's Bash output. A Workflow script has no file system and the Workflow gate reads
// args.ankur from the call, so the PM still Reads P and passes that object as the Workflow's args.
// start checks --args-file before cmdStart or cmdStartResume changes any state, in both forms.
// A relative P, a P that ends in a separator or is an existing directory, or a P whose nearest existing ancestor isn't a
// writable directory, is a usage error (exit 2).
export function checkArgsFile(f: Flags): void {
  const p = str(f, 'args-file')
  if (p === undefined) return
  if (!path.isAbsolute(p)) throw usage(`--args-file needs an absolute path, got ${p}`)
  let dir = p.endsWith(path.sep)
  let exists = false
  try {
    dir ||= statSync(p).isDirectory()
    exists = true
  } catch {
    // P does not exist yet (or can't be stat'ed): the ancestor check below decides
  }
  if (dir) throw usage(`cannot write ${flat(p)}: --args-file names a directory, not a file`)
  // An existing P this user can't write is refused here, so argsFileOut never fails after start changed state
  if (exists) {
    try {
      accessSync(p, fsConstants.W_OK)
    } catch {
      throw usage(`cannot write ${flat(p)}: --args-file names an existing file that is not writable`)
    }
  }
  let a = path.dirname(p)
  while (!existsSync(a) && path.dirname(a) !== a) a = path.dirname(a)
  let ok = false
  try {
    ok = statSync(a).isDirectory()
    if (ok) accessSync(a, fsConstants.W_OK)
  } catch {
    ok = false
  }
  if (!ok) throw usage(`cannot write ${flat(p)}: its nearest existing ancestor ${flat(a)} is not a writable directory`)
}

// Bug P (0.33.0): a stage start without --slug writes <dir>/crews/<slug>/stage-args.json per claimed crew (the stage args with only
// that crew) and that crew's stage script, so the PM launches one Workflow per crew and finishes each as it returns. Returns the
// entries in plan order.
function perCrewWorkflows(f: Flags, out: Obj): Obj[] {
  const ankur = out.ankur
  if (ankur?.kind !== 'stage' || !Array.isArray(ankur.crews) || ankur.crews.length === 0) return []
  if (str(f, 'slug') !== undefined) return []
  return (ankur.crews as Obj[]).map((e) => crewArgsFile(out, e))
}

// One crew's stage args file (the stage args with only crew e) and its crew stage script, which carries the same args
// (crewScriptFor). The PM launches that script with empty workflowArgs, so no hook changes the Workflow call. A start and a resume
// both write them, so a rerun never keeps old content.
function crewArgsFile(out: Obj, e: Obj): Obj {
  const ankur = out.ankur
  const file = `${ankur.dir}/crews/${e.slug}/stage-args.json`
  const args = { ...out, ankur: crewOnlyArgs(ankur, e) }
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(args) + '\n')
  } catch (err) {
    throw usage(`cannot write ${flat(file)}: ${(err as Error).message}`)
  }
  let scriptPath: string
  try {
    scriptPath = crewScriptFor(PLUGIN, String(ankur.scriptPath), String(ankur.dir), String(e.slug), args)
  } catch (err) {
    throw usage(`cannot write the stage script of crew ${String(e.slug)}: ${(err as Error).message}`)
  }
  return { slug: e.slug, scriptPath: flat(scriptPath), workflowArgs: {} }
}

// The one crew's launch when the stage has exactly one crew and no per-crew workflows list (start --slug S, a resume): its
// stage script and the empty workflowArgs that go with it.
function singleCrewLaunch(out: Obj): Obj | undefined {
  const ankur = out.ankur
  if (ankur?.kind !== 'stage' || !Array.isArray(ankur.crews) || ankur.crews.length !== 1) return undefined
  return crewArgsFile(out, ankur.crews[0])
}

export function argsFileOut(f: Flags, out: Obj): Obj {
  const p = str(f, 'args-file')
  if (p === undefined) {
    const wf = perCrewWorkflows(f, out)
    if (wf.length > 0) return { ...out, workflows: wf }
    // start --slug S --resume K: the resumed crew's stage script and the workflowArgs to launch it with
    const resumed = str(f, 'resume') === undefined ? undefined : singleCrewLaunch(out)
    return resumed !== undefined ? { ...out, scriptPath: resumed.scriptPath, workflowArgs: resumed.workflowArgs } : out
  }
  if (!path.isAbsolute(p)) throw usage(`--args-file needs an absolute path, got ${p}`)
  try {
    mkdirSync(path.dirname(p), { recursive: true })
    writeFileSync(p, JSON.stringify(out) + '\n')
  } catch (e) {
    throw usage(`cannot write ${flat(p)}: ${(e as Error).message}`)
  }
  const wf = perCrewWorkflows(f, out)
  const short: Obj = {
    argsFile: flat(p), scriptPath: out.ankur.scriptPath, crews: out.ankur.crews.map((e: Obj) => e.slug), held: out.held, projectManagers: out.projectManagers, refused: out.refused, stale: out.stale, unfinished: out.unfinished,
    warnings: out.warnings,
  }
  if (out.direct !== undefined) short.direct = out.direct
  if (out.missingWorktrees !== undefined) short.missingWorktrees = out.missingWorktrees
  // one crew: its stage script and workflowArgs at the top too; several crews launch only through workflows, one per entry
  const one = wf.length === 1 ? wf[0] : wf.length === 0 ? singleCrewLaunch(out) : undefined
  if (one !== undefined) {
    short.scriptPath = one.scriptPath
    short.workflowArgs = one.workflowArgs
  }
  if (wf.length > 0) short.workflows = wf
  return short
}
