// The run scorecard: `factory scorecard --dir D` prints one run's outcome, human load, quality signals, cost and time as one JSON
// line, computed from the run's own records in D. It only reads: it sweeps no transcript and writes no file, so the cost and the time
// are as fresh as the last sweep (`factory cost --dir D --repo R` sweeps and rewrites D/cost-summary.json and D/usage.jsonl).
// `node bin/factory/scorecard.ts <run dir> [--json]` prints the short table (or the scorecard, indented) for a person.
//
// What it reads, and nothing else: plan.json (crew statuses), events*.jsonl (spawn, tag, escalate, resolve, main-work, heavy-collect,
// allowance-spent), decisions.md (the goal-check lines `factory goal-check` logs), reports/<crew>/*.md (the first line of QC, UX and
// stress reports), answers/<crew>-<n>.json (rulings), cost-summary.json (spend by crew and role, already priced by bin/cost.ts with
// the repo's `pricing` config, else the list prices) and, through retro/timing.ts `analyze`, usage.jsonl (where the wall-clock went).
//
// Rule: a metric the records cannot give is null, with the reason under `unknown` at the metric's dotted path. It is never 0 and
// never a guess. `scorecardOf` throws when it would return a null with no reason, so the rule cannot be dropped by accident.
// Each metric's definition is the comment next to the code that computes it. Never imports factory.ts (its top-level await would
// make an import cycle).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { flat, isObj, need, usage } from '../core.ts'
import type { Flags, Obj } from '../core.ts'
import { summaryProblem, SUMMARY_FILE } from '../cost.ts'
import { qcK, qcRuling } from '../../hooks/register.ts'
import { firstLine, jsonLines } from './runs.ts'

export const SCORECARD_VERSION = 1

// The seven cost lines of the scorecard, in print order. `other` holds every role not named below (stress, ux, writer, rca, an
// agent no rule placed), so the seven always add up to the run.
export const ROLE_GROUPS = ['programManager', 'design', 'builder', 'testWriter', 'qc', 'runner', 'other'] as const
export type RoleGroup = (typeof ROLE_GROUPS)[number]
const GROUP_LABEL: Record<RoleGroup, string> = { programManager: 'program manager', design: 'design', builder: 'builder', testWriter: 'test-writer', qc: 'QC', runner: 'runner', other: 'other' }
const DESIGN_ROLES = new Set(['designer', 'design-engineer', 'planner', 'planning-engineer', 'checker', 'checking-engineer', 'sizing-engineer', 'po', 'product-owner'])

/**
 * The scorecard line of a cost-summary role (bin/cost.ts `roleOfName`, `planningRole`: an agent's name without its crew slug and
 * repeat number, or for a planning agent its type). `main` is the main session, which is the program manager; a role equal to its
 * crew's slug is that crew's project manager on the project-manager path, counted with it. builder takes the conflict resolver
 * too, since both write the crew's code.
 */
export function roleGroupOf(role: string, crew: string): RoleGroup {
  if (role === 'unattributed') return 'other' // an agent no rule placed: bin/cost.ts names its crew and its role the same
  if (role === 'main' || role === 'project-manager' || role === crew) return 'programManager'
  if (DESIGN_ROLES.has(role)) return 'design'
  if (role === 'builder' || role === 'resolver') return 'builder'
  if (role === 'tester') return 'testWriter'
  if (role === 'qc' || role === 'qc-engineer') return 'qc'
  if (role === 'runner') return 'runner'
  return 'other'
}

type Reasons = Record<string, string>
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const ms = (ts: unknown): number => (typeof ts === 'string' ? Date.parse(ts) : NaN)
const readObj = (p: string): Obj | undefined => {
  try {
    const v: unknown = JSON.parse(readFileSync(p, 'utf8'))
    return isObj(v) ? v : undefined
  } catch {
    return undefined
  }
}
const names = (p: string): string[] => {
  try {
    return readdirSync(p).sort()
  } catch {
    return []
  }
}

// Every event line of the run, oldest first: the rolled files events.<n>.jsonl (hooks roll events.jsonl past 3 MiB) and the live one.
function eventsOf(dir: string): Obj[] {
  const files = names(dir).filter((n) => /^events(\.\d+)?\.jsonl$/.test(n))
  const rows = files.flatMap((n) => jsonLines(`${dir}/${n}`)).filter((e) => typeof e.event === 'string')
  return rows.map((e, i) => ({ e, i, t: ms(e.ts) })).sort((a, b) => (Number.isNaN(a.t) || Number.isNaN(b.t) ? a.i - b.i : a.t - b.t || a.i - b.i)).map((x) => x.e)
}

// The total length of the union of [start, end) intervals: a moment two waits share is counted once.
function unionMs(ivs: [number, number][]): number {
  let total = 0
  let reach = -Infinity
  for (const [s, e] of ivs.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0])) {
    total += Math.max(0, e - Math.max(s, reach))
    reach = Math.max(reach, e)
  }
  return total
}

// A goal-check line of decisions.md, as `factory goal-check` logs it (bin/factory/decide.ts): `<goalCheck|full suite>[ of <goal>]
// passed|failed (exit N)|stopped by the run limit ... at <target> <sha12> | run by factory goal-check ...`.
const GOAL_CHECK = /^- [^|]*\| (goalCheck|full suite)(?: of (\S+))? (passed|failed|stopped by the run limit)\b[^|]* at \S+ [0-9a-f]{12} \| run by factory goal-check\b/

type Timing = Obj | null

/**
 * The scorecard of the run in `dir`. `timing` is retro/timing.ts `analyze(dir)`, or null with `timingWhy` when it could not run.
 * Pure but for reading files under `dir`.
 */
export function scorecardOf(dir: string, timing: Timing = null, timingWhy = 'retro/timing.ts did not run'): Obj {
  const D = flat(dir).replace(/\/+$/, '')
  const unknown: Reasons = {}
  const no = (at: string, why: string): null => {
    unknown[at] = why
    return null
  }
  const notes: string[] = []
  const events = eventsOf(D)
  const hasEvents = names(D).some((n) => /^events(\.\d+)?\.jsonl$/.test(n))
  const NO_EVENTS = 'no events.jsonl in the run dir'

  // ---- the plan ----
  const plan = readObj(`${D}/plan.json`)
  const crews: Obj[] = plan !== undefined && Array.isArray(plan.crews) ? plan.crews.filter((c: unknown): c is Obj => isObj(c) && typeof c.slug === 'string' && c.slug !== '') : []
  const slugs = crews.map((c) => String(c.slug))
  // an event of a crew, not of the main session or the planning: a re-planned crew's successor (`<slug>-2`) counts as a crew too
  const isCrew = (e: Obj): boolean => typeof e.crew === 'string' && e.crew !== 'main' && e.crew !== 'plan'

  // ---- reports: the first line of each final report file (never an interim `.run<k>.md` or `.interim.md`) ----
  const reportFiles = (slug: string, role: string): { name: string; k: number; line: string }[] =>
    names(`${D}/reports/${slug}`).flatMap((name) => {
      const m = new RegExp(`^(.*)-${role}(?:-(\\d+))?\\.md$`).exec(name)
      if (m === null || m[1] !== slug) return []
      let text = ''
      try {
        text = readFileSync(`${D}/reports/${slug}/${name}`, 'utf8')
      } catch {
        return []
      }
      return [{ name, k: m[2] === undefined ? 1 : Number(m[2]), line: role === 'qc' ? `VERDICT: ${qcRuling(text).verdict ?? 'none'}` : firstLine(text) }]
    }).sort((a, b) => a.k - b.k)

  // ---- outcome ----
  // crews.planned: the crews of plan.json. merged: status `merged`. abandoned: status `dropped`. stopped: neither, and the crew was
  // started (a spawn or pm-crew event names it, or it has a report), so the records end without its merge. notStarted: neither, and
  // nothing shows a start. The four add up to planned. finished: every crew is merged or abandoned.
  const startedCrews = new Set<string>()
  for (const e of events) if ((e.event === 'spawn' || e.event === 'pm-crew') && typeof e.crew === 'string') startedCrews.add(e.crew)
  for (const s of slugs) if (names(`${D}/reports/${s}`).length > 0) startedCrews.add(s)
  const NO_PLAN = 'no plan.json in the run dir, or it is not a plan'
  const stateOf = (c: Obj): 'merged' | 'abandoned' | 'stopped' | 'notStarted' => (c.status === 'merged' ? 'merged' : c.status === 'dropped' ? 'abandoned' : startedCrews.has(String(c.slug)) ? 'stopped' : 'notStarted')
  const count = (s: string): number => crews.filter((c) => stateOf(c) === s).length
  const merged = plan === undefined ? null : count('merged')
  const outcomeCrews = plan === undefined
    ? { planned: no('outcome.crews.planned', NO_PLAN), merged: no('outcome.crews.merged', NO_PLAN), stopped: no('outcome.crews.stopped', NO_PLAN), abandoned: no('outcome.crews.abandoned', NO_PLAN), notStarted: no('outcome.crews.notStarted', NO_PLAN) }
    : { planned: crews.length, merged, stopped: count('stopped'), abandoned: count('abandoned'), notStarted: count('notStarted') }

  // goalCheck.result: `passed` when the newest line of every goal-check step logged in decisions.md says passed, `failed` when the
  // newest line of any step says failed or stopped; null when decisions.md logs no goal check (none ran, or the run is not over).
  let log = ''
  try {
    log = readFileSync(`${D}/decisions.md`, 'utf8')
  } catch {
    log = ''
  }
  // goal: the goal id the line names, or `plan` for the plan's own check (a plan with one goal)
  const steps = new Map<string, { step: string; goal: string; result: string }>()
  for (const l of log.split('\n')) {
    const m = GOAL_CHECK.exec(l)
    if (m !== null) steps.set(`${m[1]}|${m[2] ?? ''}`, { step: m[1] as string, goal: m[2] ?? 'plan', result: m[3] === 'passed' ? 'passed' : 'failed' })
  }
  const checks = [...steps.values()]
  const goalCheck = { result: checks.length === 0 ? no('outcome.goalCheck.result', 'decisions.md logs no goal-check line') : checks.every((c) => c.result === 'passed') ? 'passed' : 'failed', steps: checks }

  // ---- human load ----
  // questions.cards: the question cards the main session put to the client (main-work `ask` events); questions.asked: the questions
  // on them. Null when the log holds no main-work event at all: then the hooks logged nothing of the main session's own work, and
  // "no card" cannot be told from "not recorded". A question the program manager typed as plain text is not recorded anywhere.
  const mainWork = events.filter((e) => e.event === 'main-work')
  const asks = mainWork.filter((e) => e.step === 'ask')
  const NO_MAIN = hasEvents ? 'events.jsonl holds no main-work event, so the main session\'s question cards were not recorded' : NO_EVENTS
  const questions = mainWork.length === 0
    ? { cards: no('humanLoad.questions.cards', NO_MAIN), asked: no('humanLoad.questions.asked', NO_MAIN) }
    : { cards: asks.length, asked: asks.reduce((n, e) => n + (Number.isInteger(e.questions) ? (e.questions as number) : 0), 0) }
  // stops.total: the times a crew stopped for a ruling: its `tag` events (QUESTION, BLOCKED, PROPOSAL), which a project manager's
  // tagged message and `factory finish` (a Workflow crew's stop) write. The ruling may be the program manager's or the client's;
  // the records do not say whose. rulings: the answer files the program manager wrote back (answers/<crew>-<n>.json).
  const tags = events.filter((e) => e.event === 'tag' && isCrew(e))
  const byTag: Record<string, number> = { QUESTION: 0, BLOCKED: 0, PROPOSAL: 0 }
  for (const e of tags) if (typeof e.tag === 'string') byTag[e.tag] = (byTag[e.tag] ?? 0) + 1
  const stops = hasEvents ? { total: tags.length, byTag } : { total: no('humanLoad.stops.total', NO_EVENTS), byTag: no('humanLoad.stops.byTag', NO_EVENTS) }
  const rulings = names(`${D}/answers`).filter((n) => /-\d+\.json$/.test(n)).length
  // inbox.raised: the items the run raised to the client's inbox (`escalate` events, one per item id); blocking: those that hold
  // a crew until resolved; resolvedByClient and resolvedByPm: by who resolved them (`resolve` events); open: raised and not resolved.
  const raised = new Map<string, Obj>()
  for (const e of events) if (e.event === 'escalate' && typeof e.id === 'string' && !raised.has(e.id)) raised.set(e.id, e)
  const resolved = new Map<string, Obj>()
  for (const e of events) if (e.event === 'resolve' && typeof e.id === 'string' && raised.has(e.id)) resolved.set(e.id, e)
  const byKind: Record<string, number> = {}
  for (const e of raised.values()) byKind[String(e.kind)] = (byKind[String(e.kind)] ?? 0) + 1
  const inbox = hasEvents
    ? {
        raised: raised.size, blocking: [...raised.values()].filter((e) => e.blocking === true).length, byKind,
        resolvedByClient: [...resolved.values()].filter((e) => e.by === 'client').length, resolvedByPm: [...resolved.values()].filter((e) => e.by === 'pm').length,
        open: raised.size - resolved.size,
      }
    : { raised: no('humanLoad.inbox.raised', NO_EVENTS), blocking: no('humanLoad.inbox.blocking', NO_EVENTS), byKind: no('humanLoad.inbox.byKind', NO_EVENTS), resolvedByClient: no('humanLoad.inbox.resolvedByClient', NO_EVENTS), resolvedByPm: no('humanLoad.inbox.resolvedByPm', NO_EVENTS), open: no('humanLoad.inbox.open', NO_EVENTS) }

  // ---- quality signals ----
  // Per crew, from its final report files. qcRounds: its QC reports (<crew>-qc.md, <crew>-qc-<k>.md). firstPass: its first QC report
  // says VERDICT: PASS (null when the crew has QC reports but not the first). qcFails: its QC reports that say FAIL. uxReworks: its
  // UX reports whose first line starts `UX: REWORK`. stressRuns and stressFindings: its stress reports and the n of their
  // `STRESSTEST: <n> findings` first lines (a `STRESSTEST: not run` report is a run with no count).
  // redHeavyChecksAfterQcPass: the crew's heavy jobs (`factory heavy`: a full suite, a build, a browser test) that ran, exited
  // non-zero and were collected after its first passing QC round ended. The QC round's end is its agent's last usage row, so the
  // count is null for a crew that passed QC when usage.jsonl has no rows for that QC agent.
  const timedCrew = (slug: string): Obj | undefined => (timing !== null && Array.isArray(timing.crews) ? timing.crews.find((c: unknown) => isObj(c) && c.slug === slug) : undefined)
  const quality: Obj[] = slugs.map((slug) => {
    const qc = reportFiles(slug, 'qc')
    const verdicts = qc.map((f) => f.line.replace('VERDICT: ', ''))
    const stress = reportFiles(slug, 'stress')
    const findings = stress.map((f) => /^STRESSTEST: (\d+) findings?\b/.exec(f.line)?.[1]).filter((n): n is string => n !== undefined).map(Number)
    let red: number | null = 0
    if (verdicts.includes('PASS')) {
      const rounds: Obj[] = Array.isArray(timedCrew(slug)?.qcRounds) ? (timedCrew(slug) as Obj).qcRounds : []
      const pass = rounds.find((q) => q.verdict === 'PASS' && Number.isFinite(ms(q.startTs)) && typeof q.ms === 'number')
      if (pass === undefined) red = no(`quality.crews.${slug}.redHeavyChecksAfterQcPass`, timing === null ? timingWhy : 'usage.jsonl has no rows for the QC agent that passed this crew, so when the pass ended is not known')
      else {
        const end = ms(pass.startTs) + (pass.ms as number)
        red = events.filter((e) => e.event === 'heavy-collect' && e.crew === slug && e.ran === true && Number.isInteger(e.exit) && e.exit !== 0 && ms(e.ts) > end).length
      }
    }
    const first = qc.find((f) => qcK(f.name) === 1)
    return {
      crew: slug, qcRounds: qc.length, verdicts,
      firstPass: qc.length === 0 ? no(`quality.crews.${slug}.firstPass`, 'the crew has no QC report') : first === undefined ? no(`quality.crews.${slug}.firstPass`, 'the crew\'s first QC report is not in reports/') : first.line === 'VERDICT: PASS',
      qcFails: verdicts.filter((v) => v === 'FAIL').length,
      uxReworks: reportFiles(slug, 'ux').filter((f) => f.line.startsWith('UX: REWORK')).length,
      stressRuns: stress.length, stressFindings: findings.reduce((a, b) => a + b, 0),
      redHeavyChecksAfterQcPass: red,
    }
  })
  const judged = quality.filter((q) => (q.qcRounds as number) > 0)
  const firstKnown = judged.filter((q) => q.firstPass !== null)
  const NO_QC = plan === undefined ? NO_PLAN : 'no crew has a QC report in reports/'
  const reds = quality.map((q) => q.redHeavyChecksAfterQcPass as number | null)
  const run = {
    // the mean QC rounds over the crews that reached QC
    qcRoundsPerCrew: judged.length === 0 ? no('quality.qcRoundsPerCrew', NO_QC) : judged.reduce((n, q) => n + (q.qcRounds as number), 0) / judged.length,
    // the share of those crews whose first QC report passed
    firstPassQcRate: firstKnown.length === 0 ? no('quality.firstPassQcRate', NO_QC) : firstKnown.filter((q) => q.firstPass === true).length / firstKnown.length,
    // the fix rounds the run paid for: every QC FAIL and every UX: REWORK starts one
    reworkRounds: plan === undefined ? no('quality.reworkRounds', NO_PLAN) : quality.reduce((n, q) => n + (q.qcFails as number) + (q.uxReworks as number), 0),
    redHeavyChecksAfterQcPass: plan === undefined ? no('quality.redHeavyChecksAfterQcPass', NO_PLAN) : reds.some((r) => r === null) ? no('quality.redHeavyChecksAfterQcPass', 'not known for every crew that passed QC; see quality.crews') : reds.reduce((a: number, b) => a + (b as number), 0),
    stressRuns: plan === undefined ? no('quality.stressRuns', NO_PLAN) : quality.reduce((n, q) => n + (q.stressRuns as number), 0),
    stressFindings: plan === undefined ? no('quality.stressFindings', NO_PLAN) : quality.reduce((n, q) => n + (q.stressFindings as number), 0),
  }

  // ---- cost ----
  // From D/cost-summary.json, which bin/cost.ts writes whole at every sweep: the run's rows since the run's start (planning
  // included), priced once by the repo's `pricing` config or else the list prices. tokens: every token of every row. usd: null when
  // any row in that line has no price (never the priced part alone). agents: distinct agent ids (the main session has none).
  // perMergedCrewUsd: the run's usd over outcome.crews.merged. runnerShare: the runner line's agents and tokens over the run's.
  const cost = ((): Obj => {
    const where = ['cost.tokens', 'cost.usd', 'cost.agents', 'cost.byRole', 'cost.perMergedCrewUsd', 'cost.runnerShare.agents', 'cost.runnerShare.tokens', 'cost.asOf']
    const none = (why: string): Obj => {
      for (const w of where) no(w, why)
      return { tokens: null, usd: null, agents: null, byRole: null, perMergedCrewUsd: null, runnerShare: { agents: null, tokens: null }, roles: [], models: [], asOf: null }
    }
    const p = `${D}/${SUMMARY_FILE}`
    if (!existsSync(p)) return none(`no ${SUMMARY_FILE} in the run dir: run factory cost --dir <run dir> --repo <repo> first`)
    const s = readObj(p)
    const bad = summaryProblem(s)
    if (s === undefined || bad !== undefined) return none(`${SUMMARY_FILE} does not hold its schema: ${bad ?? 'not a JSON object'}`)
    try {
      if (statSync(`${D}/usage.jsonl`).mtimeMs > statSync(p).mtimeMs + 1000) notes.push(`${SUMMARY_FILE} is older than usage.jsonl: the cost is behind the last sweep`)
    } catch {
      // no usage.jsonl: the summary is all there is
    }
    type Line = { agents: number; tokens: number; usd: number | null }
    const add = (t: Line, r: Obj): void => {
      t.agents += r.spawns as number
      t.tokens += r.tokens as number
      t.usd = t.usd === null || r.usd === null ? null : t.usd + (r.usd as number)
    }
    const byRole = Object.fromEntries(ROLE_GROUPS.map((g) => [g, { agents: 0, tokens: 0, usd: 0 } as Line])) as Record<RoleGroup, Line>
    const roles = new Map<string, Line & { group: RoleGroup }>()
    for (const c of s.crews as Obj[])
      for (const r of c.roles as Obj[]) {
        const group = roleGroupOf(String(r.role), String(c.crew))
        add(byRole[group], r)
        // the raw role line, so `other` and each group can be read apart; a project manager is named by its crew, so it is listed as such
        const name = group === 'programManager' && r.role !== 'main' ? 'project-manager' : String(r.role)
        const line = roles.get(name) ?? { group, agents: 0, tokens: 0, usd: 0 }
        roles.set(name, line)
        add(line, r)
      }
    const total = s.run as Obj
    const agents = ROLE_GROUPS.reduce((n, g) => n + byRole[g].agents, 0)
    const usd = num(total.usd)
    if (usd === null) no('cost.usd', 'a model in the run has no price in the pricing config or the list prices; see cost.models')
    const per = usd === null ? no('cost.perMergedCrewUsd', 'the run\'s usd is not known') : merged === null ? no('cost.perMergedCrewUsd', NO_PLAN) : merged === 0 ? no('cost.perMergedCrewUsd', 'no crew merged') : usd / merged
    for (const g of ROLE_GROUPS) if (byRole[g].usd === null) no(`cost.byRole.${g}.usd`, 'a row of this role has no price')
    const lines = [...roles].map(([role, l]) => ({ role, ...l })).sort((a, b) => b.tokens - a.tokens || (a.role < b.role ? -1 : 1))
    lines.forEach((l, i) => { if (l.usd === null) no(`cost.roles.${i}.usd`, 'a row of this role has no price') })
    const models = (s.models as Obj[]).map((m) => ({ model: m.model, tokens: m.tokens, usd: m.usd }))
    models.forEach((m, i) => { if (m.usd === null) no(`cost.models.${i}.usd`, 'this model has no price in the pricing config or the list prices') })
    return {
      tokens: total.tokens, usd, agents, byRole, perMergedCrewUsd: per,
      runnerShare: {
        agents: agents === 0 ? no('cost.runnerShare.agents', 'the cost summary counts no agent') : byRole.runner.agents / agents,
        tokens: total.tokens === 0 ? no('cost.runnerShare.tokens', 'the cost summary counts no token') : byRole.runner.tokens / (total.tokens as number),
      },
      roles: lines, models, asOf: s.at,
    }
  })()

  // ---- time ----
  // From retro/timing.ts `analyze` (its header defines the split). wallMs: from the plan's approval (or the first crew's first
  // activity, when later) to the last crew's last activity. crewMs: the crews' own wall-clocks added up (crews run in parallel, so it
  // can exceed wallMs). testRunMs: crew time a runner spent running tests or another heavy command; a test a builder or tester runs
  // inside its own agent is in agentWorkMs. heavySlotWaitMs: crew time a runner waited for a heavy slot. waitRulingMs: crew time
  // between a stop and the ruling file that answers it, the client's and the program manager's rulings alike.
  // sessionMs: from the first to the last usage row of every session of the run, planning included.
  const time = ((): Obj => {
    const keys = ['wallMs', 'crewMs', 'testRunMs', 'heavySlotWaitMs', 'qcMs', 'agentWorkMs', 'waitRulingMs', 'sessionMs']
    const out: Obj = { startTs: null, endTs: null }
    const r = timing !== null && isObj(timing.run) ? timing.run : undefined
    if (r === undefined) {
      for (const k of keys) out[k] = no(`time.${k}`, timingWhy)
      no('time.startTs', timingWhy)
      no('time.endTs', timingWhy)
      return out
    }
    const NO_START = 'no crew has a start time: events.jsonl holds no crew spawn and usage.jsonl no crew row'
    const timed = typeof r.startTs === 'string'
    out.startTs = timed ? r.startTs : no('time.startTs', NO_START)
    out.endTs = timed ? r.endTs : no('time.endTs', NO_START)
    out.wallMs = timed ? r.wallMs : no('time.wallMs', NO_START)
    out.crewMs = timed ? r.crewMs : no('time.crewMs', NO_START)
    const rows = isObj(r.usage) && typeof r.usage.rows === 'number' ? r.usage.rows : 0
    const NO_ROWS = 'usage.jsonl has no rows, so no agent has a time span: run factory cost --dir <run dir> --repo <repo> first'
    const totals: Obj = isObj(r.totals) ? r.totals : {}
    for (const [k, from] of [['testRunMs', 'testRunMs'], ['heavySlotWaitMs', 'heavyWaitMs'], ['qcMs', 'qcMs'], ['agentWorkMs', 'agentWorkMs']] as const)
      out[k] = !timed ? no(`time.${k}`, NO_START) : rows === 0 ? no(`time.${k}`, NO_ROWS) : num(totals[from]) ?? no(`time.${k}`, 'retro/timing.ts gave no figure')
    out.waitRulingMs = timed ? num(totals.waitRulingMs) ?? no('time.waitRulingMs', 'retro/timing.ts gave no figure') : no('time.waitRulingMs', NO_START)
    const sessions: Obj[] = isObj(r.usage) && Array.isArray(r.usage.sessions) ? r.usage.sessions : []
    const firsts = sessions.map((x) => ms(x.firstTs)).filter(Number.isFinite)
    const lasts = sessions.map((x) => ms(x.lastTs)).filter(Number.isFinite)
    out.sessionMs = firsts.length === 0 ? no('time.sessionMs', NO_ROWS) : Math.max(...lasts) - Math.min(...firsts)
    const without = isObj(r.usage) && Array.isArray(r.usage.agentsWithoutRows) ? r.usage.agentsWithoutRows.length : 0
    if (rows > 0 && without > 0) notes.push(`${without} spawned agents have no usage row: their time is in no category`)
    return out
  })()
  // waitingOnUserMs: the time during which a question card was open on the main session (an `ask` event to its `ask-done`, or to
  // the next `reset`), or a blocking inbox item the client later resolved was open (its `escalate` to its `resolve` by the client),
  // overlaps counted once. A floor, not the whole wait: a card still open, an item still open and a question asked as plain text
  // add nothing. Null when the log holds no main-work event (see questions) and no inbox item.
  const waits: [number, number][] = []
  const open = new Map<string, number>()
  for (const e of mainWork) {
    const t = ms(e.ts)
    if (Number.isNaN(t)) continue
    if (e.step === 'ask' && typeof e.call === 'string') open.set(e.call, t)
    else if (e.step === 'ask-done' && typeof e.call === 'string' && open.has(e.call)) {
      waits.push([open.get(e.call) as number, t])
      open.delete(e.call)
    } else if (e.step === 'reset') {
      for (const s of open.values()) waits.push([s, t])
      open.clear()
    }
  }
  for (const [id, e] of raised) {
    const r = resolved.get(id)
    if (e.blocking === true && r !== undefined && r.by === 'client' && Number.isFinite(ms(e.ts)) && Number.isFinite(ms(r.ts))) waits.push([ms(e.ts), ms(r.ts)])
  }
  time.waitingOnUserMs = mainWork.length === 0 && raised.size === 0 ? no('time.waitingOnUserMs', hasEvents ? 'events.jsonl holds no main-work event and no inbox item, so no wait on the client was recorded' : NO_EVENTS) : unionMs(waits)
  if (open.size > 0) notes.push(`${open.size} question card${open.size === 1 ? ' was' : 's were'} still open at the end of the log: not in waitingOnUserMs`)

  const card: Obj = {
    v: SCORECARD_VERSION, dir: D, session: path.posix.basename(D), ankurVersion: pluginVersion(), at: new Date().toISOString(),
    finished: plan === undefined ? no('finished', NO_PLAN) : crews.length > 0 && crews.every((c) => c.status === 'merged' || c.status === 'dropped'),
    outcome: { crews: outcomeCrews, goalCheck },
    humanLoad: { questions, stops, rulings, inbox },
    quality: { ...run, crews: quality },
    cost,
    time,
    notes,
    unknown,
  }
  const missing = unreasoned(card)
  if (missing.length > 0) throw new Error(`scorecard: a null with no reason at ${missing.join(', ')}`)
  return card
}

// The dotted paths of every null in the scorecard that `unknown` gives no reason for. An array is walked by index, but the per-crew
// quality list is addressed by crew slug, as its reasons are.
export function unreasoned(card: Obj): string[] {
  const unknown: Reasons = isObj(card.unknown) ? (card.unknown as Reasons) : {}
  const out: string[] = []
  const walk = (v: unknown, at: string): void => {
    if (v === null) {
      if (!Object.hasOwn(unknown, at)) out.push(at)
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}.${at === 'quality.crews' && isObj(x) && typeof x.crew === 'string' ? x.crew : i}`))
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) walk(x, at === '' ? k : `${at}.${k}`)
  }
  for (const [k, v] of Object.entries(card)) if (k !== 'unknown') walk(v, k)
  return out
}

// The plugin's version, from its manifest two directories up; null when it cannot be read (a copy without the manifest).
function pluginVersion(): string | null {
  const m = readObj(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.claude-plugin', 'plugin.json'))
  return m !== undefined && typeof m.version === 'string' ? m.version : null
}

// ---- the short table ----

const dur = (v: unknown): string => {
  if (typeof v !== 'number') return 'unknown'
  const m = Math.round(v / 60000)
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`
}
const usdText = (v: unknown): string => (typeof v === 'number' ? `$${v.toFixed(2)}` : 'unknown')
const pct = (v: unknown): string => (typeof v === 'number' ? `${Math.round(v * 100)}%` : 'unknown')
const n = (v: unknown): string => (typeof v === 'number' ? (Number.isInteger(v) ? v.toLocaleString('en-US') : v.toFixed(2)) : 'unknown')

/** The scorecard as a short table for a person, one string per line. Every unknown figure reads `unknown`, with its reason at the end. */
export function renderScorecard(s: Obj): string[] {
  const o = s.outcome.crews
  const h = s.humanLoad
  const q = s.quality
  const c = s.cost
  const t = s.time
  const out = [
    `ankur scorecard: run ${s.session}${typeof s.ankurVersion === 'string' ? ` (ankur ${s.ankurVersion})` : ''}${s.finished === true ? '' : s.finished === false ? ', not finished' : ''}`,
    `Outcome  crews ${n(o.planned)} planned: ${n(o.merged)} merged, ${n(o.stopped)} stopped, ${n(o.abandoned)} abandoned, ${n(o.notStarted)} not started | goal check ${s.outcome.goalCheck.result ?? 'unknown'}`,
    `Human    ${n(h.questions.asked)} questions on ${n(h.questions.cards)} cards | ${n(h.stops.total)} stops for a ruling | ${n(h.inbox.raised)} inbox items (${n(h.inbox.blocking)} blocking)`,
    `Quality  QC rounds per crew ${n(q.qcRoundsPerCrew)} | first-pass QC ${pct(q.firstPassQcRate)} | rework rounds ${n(q.reworkRounds)} | red heavy checks after a QC pass ${n(q.redHeavyChecksAfterQcPass)} | stress findings ${n(q.stressFindings)}`,
    `Cost     ${n(c.tokens)} tokens, ${usdText(c.usd)} | per merged crew ${usdText(c.perMergedCrewUsd)} | runners ${pct(c.runnerShare.agents)} of agents, ${pct(c.runnerShare.tokens)} of tokens`,
  ]
  if (isObj(c.byRole)) {
    const w = Math.max(...ROLE_GROUPS.map((g) => GROUP_LABEL[g].length))
    out.push(`  ${'role'.padEnd(w)}  ${'agents'.padStart(7)}  ${'tokens'.padStart(14)}  ${'usd'.padStart(10)}`)
    for (const g of ROLE_GROUPS) out.push(`  ${GROUP_LABEL[g].padEnd(w)}  ${n(c.byRole[g].agents).padStart(7)}  ${n(c.byRole[g].tokens).padStart(14)}  ${usdText(c.byRole[g].usd).padStart(10)}`)
  }
  out.push(`Time     wall ${dur(t.wallMs)} | crew time ${dur(t.crewMs)} | test runs ${dur(t.testRunMs)} | waiting on the client ${dur(t.waitingOnUserMs)}`)
  for (const note of s.notes as string[]) out.push(`Note     ${note}`)
  const reasons = Object.entries(s.unknown as Reasons)
  if (reasons.length > 0) out.push('Unknown', ...reasons.map(([k, why]) => `  ${k}: ${why}`))
  return out
}

// retro/ is loaded here, when the command runs, so a plugin copy without it still gives the rest of the scorecard.
async function timingOf(dir: string): Promise<{ timing: Timing; why: string }> {
  try {
    const { analyze } = await import('../../retro/timing.ts')
    return { timing: analyze(dir), why: '' }
  } catch (e) {
    return { timing: null, why: `retro/timing.ts could not read the run: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}` }
  }
}

// `scorecard --dir D`: {ok, scorecard, table}. Refuses nothing but a missing or relative --dir: an empty run dir gives a scorecard of nulls.
export async function cmdScorecard(f: Flags): Promise<Obj> {
  const d = need(f, 'dir')
  if (!path.isAbsolute(d)) throw usage(`--dir must be an absolute path, got ${d}`)
  if (!existsSync(d) || !statSync(d).isDirectory()) throw usage(`--dir is not a directory: ${flat(d)}`)
  const { timing, why } = await timingOf(flat(d))
  const scorecard = scorecardOf(flat(d), timing, why)
  return { ok: true, scorecard, table: renderScorecard(scorecard) }
}

if (import.meta.filename === process.argv[1]) {
  const args = process.argv.slice(2)
  const dir = args.find((a) => !a.startsWith('--'))
  if (dir === undefined || !existsSync(dir)) {
    process.stderr.write('usage: node scorecard.ts <run dir> [--json]\n')
    process.exit(2)
  }
  const abs = flat(path.resolve(dir))
  const { timing, why } = await timingOf(abs)
  const card = scorecardOf(abs, timing, why)
  process.stdout.write(args.includes('--json') ? JSON.stringify(card, null, 2) + '\n' : renderScorecard(card).join('\n') + '\n')
}
