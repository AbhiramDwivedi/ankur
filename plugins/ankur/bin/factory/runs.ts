// Reading Workflow runs and QC reports: run transcripts, liveness, and the per-crew QC, rework and spend tallies. Moved
// unchanged from bin/factory.ts (0.31.0 item 5). Never imports factory.ts, whose top-level await would make an import cycle.
import { existsSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { flat, isObj, need, parseLabel, readJson, runDirOf, usage } from '../core.ts'
import type { Flags, Obj } from '../core.ts'
import { repoOf, run as gitRun } from './cli.ts'
import { transcriptsOf } from '../transcripts.ts'
import { sessionsOf } from '../cost.ts'
import { replanApprovals } from '../inbox.ts'
import { loadPlan } from './plan-file.ts'
import { pmReplansOf, qcFails, qcK, unbannered } from '../../hooks/register.ts'
import type { QcFile } from '../../hooks/register.ts'

// `migrate-names [--repo R] [--yes]` (0.36.0 rename): moves .claude/truss.json to .claude/ankur.json and <git common dir>/truss to // ankur-allow-truss
// <git common dir>/ankur. Without --yes it only reports what it would move. Never moves onto an existing new name, never commits.
type NameMove = { what: 'config' | 'run-dir'; from: string; to: string; action: 'move' | 'skip'; how?: 'git mv' | 'rename'; why?: string; done: boolean }
export function cmdMigrateNames(f: Flags): Obj {
  const yes = f.yes === true || f.yes === 'true'
  if (typeof f.yes === 'string' && f.yes !== 'true') throw usage('--yes takes no value')
  const repo = repoOf(f)
  const actions: NameMove[] = []
  const oldRel = path.join('.claude', 'truss.json') // ankur-allow-truss
  const newRel = path.join('.claude', 'ankur.json')
  const oldCfg = path.join(repo, oldRel)
  const newCfg = path.join(repo, newRel)
  if (existsSync(oldCfg)) {
    if (existsSync(newCfg)) {
      actions.push({ what: 'config', from: flat(oldCfg), to: flat(newCfg), action: 'skip', why: 'both exist; the new one wins', done: false })
    } else {
      const tracked = gitRun(repo, ['ls-files', '--error-unmatch', '--', oldRel]).status === 0
      const a: NameMove = { what: 'config', from: flat(oldCfg), to: flat(newCfg), action: 'move', how: tracked ? 'git mv' : 'rename', done: false }
      if (yes) {
        if (tracked) {
          const r = gitRun(repo, ['mv', '--', oldRel, newRel])
          if (r.status !== 0) throw usage(`git mv failed: ${r.err || r.out}`)
        } else renameSync(oldCfg, newCfg)
        a.done = true
      }
      actions.push(a)
    }
  }
  const g = gitRun(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (g.status !== 0) throw usage(`could not find the git dir of ${repo}: ${g.err}`)
  const oldRun = path.join(g.out, 'truss') // ankur-allow-truss
  const newRun = path.join(g.out, 'ankur')
  if (existsSync(oldRun)) {
    if (existsSync(newRun)) {
      actions.push({ what: 'run-dir', from: flat(oldRun), to: flat(newRun), action: 'skip', why: 'both exist; the new one wins', done: false })
    } else {
      const a: NameMove = { what: 'run-dir', from: flat(oldRun), to: flat(newRun), action: 'move', how: 'rename', done: false }
      if (yes) {
        renameSync(oldRun, newRun)
        a.done = true
      }
      actions.push(a)
    }
  }
  return { ok: true, dryRun: !yes, actions, committed: false, note: actions.length === 0 ? 'nothing to move' : yes ? 'moved; nothing is committed' : 'dry run; run again with --yes to move' }
}

export type RunAgent = { agentId: string; label: string; phase: string | undefined; hasResult: boolean; result: unknown; meta: Obj | undefined; transcript: string }
export type WfRun = { id: string; dir: string; journal: Obj[]; agents: RunAgent[] }
export const jsonLines = (p: string): Obj[] =>
  readFileSync(p, 'utf8').split('\n').filter((l) => l.trim() !== '').flatMap((l) => {
    try {
      const v = JSON.parse(l)
      return isObj(v) ? [v] : []
    } catch {
      return []
    }
  })
// One Workflow run dir read: its journal lines and, per `started` line, the agent's label, last result, meta file and transcript path.
export function runOf(runDir: string): WfRun {
  const dir = flat(runDir)
  const journalPath = `${dir}/journal.jsonl`
  const journal = existsSync(journalPath) ? jsonLines(journalPath) : []
  const agents: RunAgent[] = []
  for (const line of journal) {
    if (line.type !== 'started' || typeof line.agentId !== 'string' || typeof line.label !== 'string') continue
    const results = journal.filter((l) => l.type === 'result' && l.agentId === line.agentId)
    const metaPath = `${dir}/agent-${line.agentId}.meta.json`
    agents.push({
      agentId: line.agentId, label: line.label, phase: typeof line.phase === 'string' ? line.phase : undefined,
      hasResult: results.length > 0, result: results.length > 0 ? results[results.length - 1].result : undefined,
      meta: existsSync(metaPath) ? readJson(metaPath) : undefined, transcript: `${dir}/agent-${line.agentId}.jsonl`,
    })
  }
  return { id: path.basename(dir), dir, journal, agents }
}
// Every run dir under the transcripts root (sorted by name), each read with runOf.
export function runsOf(transcriptsDir: string): WfRun[] {
  const root = flat(transcriptsDir)
  if (!existsSync(root)) return []
  return readdirSync(root).sort().filter((n) => statSync(`${root}/${n}`).isDirectory()).map((n) => runOf(`${root}/${n}`))
}

// The model Claude Code writes on an assistant record it made up itself (an API error, an outage): no model ran.
export const SYNTHETIC_MODEL = '<synthetic>'
// First and last record timestamp, the model, the request effort and the tool uses of an agent transcript. `model` is the
// last real model, never SYNTHETIC_MODEL; `synthetic` is true when the transcript has assistant records and every one is synthetic.
export function transcriptFacts(agentJsonl: string): { firstTs: string | undefined; lastTs: string | undefined; model: string | undefined; effort: string | undefined; tools: { name: string; input: Obj }[]; synthetic: boolean } {
  const facts = { firstTs: undefined as string | undefined, lastTs: undefined as string | undefined, model: undefined as string | undefined, effort: undefined as string | undefined, tools: [] as { name: string; input: Obj }[], synthetic: false }
  let fake = 0
  if (!existsSync(agentJsonl)) return facts
  for (const rec of jsonLines(agentJsonl)) {
    if (typeof rec.timestamp === 'string') {
      facts.firstTs ??= rec.timestamp
      facts.lastTs = rec.timestamp
    }
    const effort = rec.message?.output_config?.effort ?? rec.output_config?.effort
    if (typeof effort === 'string') facts.effort = effort
    if (rec.type === 'assistant' && isObj(rec.message)) {
      if (rec.message.model === SYNTHETIC_MODEL) fake++
      else if (typeof rec.message.model === 'string') facts.model = rec.message.model
      if (Array.isArray(rec.message.content)) for (const c of rec.message.content) if (isObj(c) && c.type === 'tool_use') facts.tools.push({ name: String(c.name), input: isObj(c.input) ? c.input : {} })
    }
  }
  facts.synthetic = fake > 0 && facts.model === undefined
  return facts
}

// The newest mtime (ms) over a run's journal.jsonl and every agent-*.jsonl; 0 when none.
export function newestMtime(runDir: string): number {
  const dir = flat(runDir)
  if (!existsSync(dir)) return 0
  let newest = 0
  for (const n of readdirSync(dir)) if (n === 'journal.jsonl' || (n.startsWith('agent-') && n.endsWith('.jsonl'))) newest = Math.max(newest, statSync(`${dir}/${n}`).mtimeMs)
  return newest
}
// 30 minutes: a run with nothing newer than this is not live.
export const STALE_MS = 1800000
// Rule 3: live unless the crew's newest factory spawn (ISO string or ms) and the run's newest mtime are both more than STALE_MS before `now`.
export function isLive(spawnTs: string | number, runDir: string | undefined, now: number): boolean {
  const spawn = typeof spawnTs === 'number' ? spawnTs : Date.parse(spawnTs)
  const newest = runDir === undefined ? 0 : newestMtime(runDir)
  return !(now - spawn > STALE_MS && now - newest > STALE_MS)
}

// The crew's report files D/reports/<slug>/*.md as QcFile[] ({name with .md, text, mtimeMs}), sorted by name.
export function reportsOf(dir: string, slug: string): QcFile[] {
  const d = `${dir}/reports/${slug}`
  if (!existsSync(d)) return []
  return readdirSync(d).filter((n) => n.endsWith('.md')).sort().map((name) => ({ name, text: readFileSync(`${d}/${name}`, 'utf8'), mtimeMs: statSync(`${d}/${name}`).mtimeMs }))
}
// The k of every logged re-plan of the crew, decision line `re-planned: <slug> from qc-<k>`, in file order.
export function replansOf(log: string, slug: string): number[] {
  const ks: number[] = []
  for (const m of log.matchAll(/^- [^|]*\|\s*(?:\[[A-Za-z0-9._-]+\] )?re-planned: ([A-Za-z0-9._-]+) from qc-(\d+)\b/gm)) if (m[1] === slug) ks.push(Number(m[2]))
  return ks
}
// The k of the crew's newest logged re-plan, or undefined when none. `allowed` honours only the first that many lines, so a
// re-plan past the cap starts no fresh count.
export function replannedFrom(log: string, slug: string, allowed = Infinity): number | undefined {
  const ks = replansOf(log, slug)
  const n = Math.min(ks.length, Math.max(0, allowed))
  return n === 0 ? undefined : ks[n - 1]
}
// How many re-plans a crew may take on the PM's word alone (0.47.0). A re-plan past it starts a fresh count only after the client
// approves a `replan` inbox item that names the crew: each approval honours one more re-plan line.
export const PM_REPLANS = 1
// The k of the newest re-plan of the crew that starts a fresh count, or undefined when none does. The inbox is read only when the
// crew has logged more re-plans than PM_REPLANS, so a run that keeps to the cap never reads it.
export function honouredReplan(dir: string, slug: string): number | undefined {
  const p = `${dir}/decisions.md`
  if (!existsSync(p)) return undefined
  const log = readFileSync(p, 'utf8')
  const ks = replansOf(log, slug)
  if (ks.length <= PM_REPLANS) return ks[ks.length - 1]
  return replannedFrom(log, slug, PM_REPLANS + replanApprovalsOf(dir, slug))
}
// The client's approvals of a re-plan past the cap for the crew in the session `dir` names; 0 when the inbox cannot be read.
function replanApprovalsOf(dir: string, slug: string): number {
  try {
    return replanApprovals(dir, path.basename(flat(dir).replace(/\/+$/, '')), slug)
  } catch {
    return 0
  }
}
// Whether one more logged re-plan of crew `slug` would start a fresh count: the crew's re-plan lines of both forms (`from qc-<k>`
// on the Workflow path, `as <slug>-<n>` on the program manager path) are fewer than PM_REPLANS plus the client's approved
// `replan` items for it. factory decide refuses a program-manager-path line past that, so the hook can honour every such line.
export function replanRoom(dir: string, slug: string): { logged: number; allowed: number } {
  const p = `${dir}/decisions.md`
  const log = existsSync(p) ? readFileSync(p, 'utf8') : ''
  const logged = replansOf(log, slug).length + pmReplansOf(log, slug).length
  return { logged, allowed: logged < PM_REPLANS ? PM_REPLANS : PM_REPLANS + replanApprovalsOf(dir, slug) }
}
// The crew's QC files that count toward its spend: an honoured re-plan starts a fresh count, so only -qc-<k> and later count.
export function countedQc(dir: string, slug: string, files: readonly QcFile[]): QcFile[] {
  const k = honouredReplan(dir, slug)
  return k === undefined ? [...files] : files.filter((f) => qcK(f.name) >= k)
}
// The first non-empty line of a report text, trimmed ('' when none), past a BOM and one leading
// "[harness:" paragraph, as stage.js's unbannered and the QC count read the same reply.
export const firstLine = (text: string): string => unbannered(text.replace(/^﻿/, '').replace(/\r/g, '')).split('\n').map((l) => l.trim()).find((l) => l !== '') ?? ''
// The crew's ux report files `<slug>-ux.md` and `<slug>-ux-<n>.md` (interim `.run<k>.md` files never match), with their label number.
const uxReports = (slug: string, files: readonly QcFile[]): (QcFile & { n: number })[] =>
  files.flatMap((f) => {
    const m = /^(.*)-ux(?:-(\d+))?\.md$/.exec(f.name)
    return m !== null && m[1] === slug ? [{ ...f, n: m[2] === undefined ? 1 : Number(m[2]) }] : []
  })
// The crew's UX: REWORK reports that count toward its UX spend. They follow the since rule of qcFails, and an honoured
// re-plan from qc-<k> counts only those modified at or after <slug>-qc-<k>.md (the bare <slug>-qc.md for k 1), as countedQc does.
export function uxReworks(dir: string, slug: string, files: readonly QcFile[], since = 0): number {
  const k = honouredReplan(dir, slug)
  let from = since
  if (k !== undefined) {
    const qc = files.find((f) => f.name === (k <= 1 ? `${slug}-qc.md` : `${slug}-qc-${k}.md`))
    // a re-plan whose QC file is gone resets the count: no ux report counts
    if (qc === undefined) return 0
    from = Math.max(from, qc.mtimeMs)
  }
  return uxReports(slug, files).filter((f) => f.mtimeMs >= from && firstLine(f.text).startsWith('UX: REWORK')).length
}
// The crew's QC repair spend: its counted QC FAIL reports (client ruling: stress-test rounds add nothing). UX reworks have their
// own allowance since 0.47.0 (uxSpentOf), so a UX rework no longer uses up the QC fix round.
export function spentOf(dir: string, slug: string, since = 0): number {
  return qcFails(slug, countedQc(dir, slug, reportsOf(dir, slug)), since)
}
// The crew's UX repair spend: its counted UX: REWORK reports, held against uxAllowance.
export function uxSpentOf(dir: string, slug: string, since = 0): number {
  return uxReworks(dir, slug, reportsOf(dir, slug), since)
}
// The crew's newest direction, {label, text} of its highest-numbered ux report whose first non-empty line is
// UX: DIRECTION, or null when it has none.
export function directionOf(dir: string, slug: string): { label: string; text: string } | null {
  const dirs = uxReports(slug, reportsOf(dir, slug)).filter((f) => /^UX: DIRECTION\b/.test(firstLine(f.text)))
  if (dirs.length === 0) return null
  const top = dirs.reduce((a, b) => (b.n > a.n ? b : a))
  // the reply as stage.js keeps it (replyOf): no BOM, no harness banner, no CR, trimmed
  return { label: top.name.replace(/\.md$/, ''), text: unbannered(top.text.replace(/^﻿/, '').replace(/\r/g, '')).trim() }
}
// {role: next free label number} from the crew's report files: `<slug>-qc.md` and `-qc-2.md` give {"qc": 3}.
export function labelFromOf(dir: string, slug: string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const f of reportsOf(dir, slug)) {
    if (/\.run\d+\.md$/.test(f.name)) continue
    const p =parseLabel(f.name.replace(/\.md$/, ''))
    if (p !== undefined && p.slug === slug) out[p.role] = Math.max(out[p.role] ?? 1, p.n + 1)
  }
  return out
}
// The crew's newest `by: "factory"` spawn line in D/events.jsonl, or undefined when it has none.
export function factorySpawned(dir: string, slug: string): Obj | undefined {
  const p = `${dir}/events.jsonl`
  if (!existsSync(p)) return undefined
  const lines = jsonLines(p).filter((e) => e.event === 'spawn' && e.crew === slug && e.by === 'factory')
  return lines[lines.length - 1]
}

// The runs of this session: the dirs next to the transcript dir T (T's parent is the runs root).
export const runsNextTo = (transcript: string): WfRun[] => runsOf(path.dirname(flat(transcript).replace(/\/+$/, '')))
export const eventsOf = (dir: string): Obj[] => (existsSync(`${dir}/events.jsonl`) ? jsonLines(`${dir}/events.jsonl`) : [])

// The runs that hold one of the crew's labels, oldest first (newest mtime, then id).
export const crewRunsOf = (runs: WfRun[], slug: string): WfRun[] =>
  runs.filter((r) => r.agents.some((a) => parseLabel(a.label)?.slug === slug)).sort((a, b) => newestMtime(a.dir) - newestMtime(b.dir) || (a.id < b.id ? -1 : 1))
// The task name a member's prompt gives: the `Task: <name>` line directly followed by a `Files you may change:` line, read from
// the first user record of the agent transcript (a string, or an array of text blocks). undefined when there is none.
export function promptTask(transcript: string): string | undefined {
  if (!existsSync(transcript)) return undefined
  const first = jsonLines(transcript).find((rec) => rec.type === 'user')
  const c = first?.message?.content
  const text = typeof c === 'string' ? c : Array.isArray(c) ? c.map((b: unknown) => (typeof b === 'string' ? b : isObj(b) && typeof b.text === 'string' ? b.text : '')).join('\n') : ''
  const lines = text.split('\n')
  for (let i = 0; i + 1 < lines.length; i++) {
    const m = /^\s*Task: (.+?)\s*$/.exec(lines[i] as string)
    if (m?.[1] !== undefined && /^\s*Files you may change:/.test(lines[i + 1] as string)) return m[1]
  }
  return undefined
}

// The find-run command: a new PM session lists the runs an earlier PM session left unfinished. It scans one
// level of `<git common dir>/ankur/*/plan.json`; there is no pointer file. A run is listed when its plan is approved and at
// least one crew is neither merged nor dropped.
const SAFE = /^[A-Za-z0-9._-]+$/

// The sorted, slashed paths of the files directly under D/reports/<slug> and D/crews/<slug>: what an earlier session saved.
function resultsOf(dir: string, slug: string): string[] {
  if (!SAFE.test(slug) || slug === '.' || slug === '..') return []
  const out: string[] = []
  for (const sub of ['reports', 'crews']) {
    const d = `${dir}/${sub}/${slug}`
    if (!existsSync(d)) continue
    try {
      for (const e of readdirSync(d, { withFileTypes: true })) if (e.isFile()) out.push(`${d}/${e.name}`)
    } catch {
      // an unreadable result dir lists nothing
    }
  }
  return out.sort()
}

export function cmdFindRun(f: Flags): Obj {
  const root = runDirOf(flat(need(f, 'repo')))
  let names: string[] = []
  try {
    names = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()
  } catch {
    // no ankur dir: no runs
  }
  const runs: { dir: string; session: string; approvedAt: string; transcript: string | null; crews: Obj[] }[] = []
  for (const name of names) {
    const dir = `${root}/${name}`
    let plan: Obj
    try {
      plan = loadPlan(dir)
    } catch {
      continue // no plan.json, or one that is broken or not a plan: skipped, never an error
    }
    if (plan.approvedAt === null || plan.approvedAt === undefined || plan.approvedAt === '') continue
    const crews = plan.crews
      .filter((c: unknown): c is Obj => isObj(c) && typeof c.slug === 'string' && c.status !== 'merged' && c.status !== 'dropped')
      .map((c: Obj) => ({ slug: String(c.slug), status: c.status, stage: c.stage, results: resultsOf(dir, String(c.slug)) }))
    if (crews.length === 0) continue
    runs.push({ dir, session: name, approvedAt: String(plan.approvedAt), transcript: transcriptsOf(name).main, crews })
  }
  const at = (r: { approvedAt: string }): number => {
    const t = Date.parse(r.approvedAt)
    return Number.isNaN(t) ? 0 : t
  }
  runs.sort((a, b) => at(b) - at(a) || (a.approvedAt < b.approvedAt ? 1 : a.approvedAt > b.approvedAt ? -1 : 0))
  return { runs }
}

// The runs of every session of the run in `dir` (sessionsOf), plus the runs next to `transcript`; a run is listed once, by id.
export function runsOfSessions(dir: string, transcript: string, env: NodeJS.ProcessEnv = process.env): WfRun[] {
  const out = new Map<string, WfRun>()
  for (const r of runsNextTo(transcript)) out.set(r.id, r)
  const { root } = transcriptsOf('-', env)
  let projects: string[] = []
  try {
    projects = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()
  } catch {
    projects = []
  }
  for (const sid of sessionsOf(dir))
    for (const proj of projects) {
      const wf = `${root}/${proj}/${sid}/subagents/workflows`
      if (!existsSync(wf)) continue
      for (const r of runsOf(wf)) if (!out.has(r.id)) out.set(r.id, r)
    }
  return [...out.values()]
}
