// Spend, budgets and the cost command (contract-025 section 4).
// The meter is a sweep of the transcripts of every session that ran the run (sessionsOf) into D/usage.jsonl under the lock D/locks/usage; attribution to a crew is resolved at read time.
// No price is written here: prices come from the client's `pricing` config, else the list prices in list-prices.ts. Imports node: builtins and relative paths only, and never factory.ts
// (its top-level await would make an import cycle).

import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { absDirOf, budgetRaises } from './inbox.ts'
import { LIST_PRICES, listKeyOf } from './list-prices.ts'
import { CREW_NAME_PREFIXES } from './names.ts'
import { runConfigOf, flat, isObj, need, parseLabel, readJson, str } from './core.ts'
import { StoreBusy, createExclusive, readJsonl, withLock, writeJsonAtomic } from './lock.ts'
import { transcriptsOf } from './transcripts.ts'
import type { Flags, Obj } from './core.ts'

export type BudgetVerdict = { held: false } | { held: true; scope: 'run' | 'crew' | 'workType' | 'session'; spentUsd: number | null; limitUsd: number; why: string; ref?: string }
export type SweepOut = { rows: number; files: number; bad: number; found: number; busy?: true; summaryError?: string }
// `summary: 'always'` rewrites D/cost-summary.json even when the sweep found no new rows (factory cost, a crew start, a crew finish)
type SweepOpts = { platform?: NodeJS.Platform; waitMs?: number; summary?: 'always' }

const CHUNK = 4 * 1024 * 1024 // a transcript is read in chunks of this size, each cut at its last newline
const MAIN = 'main'
const UNATTRIBUTED = 'unattributed'
// The summary's line for the spend before the plan's approval that no crew owns: the PM, the design engineer, the checkers.
export const PLANNING = 'planning'

// ==== sweep ====

const count = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}
const iso = (v: unknown): string => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : new Date().toISOString())

// One usage row from a transcript line, or undefined when it is not an assistant line with usage, or its token fields are all zero (<synthetic>).
// The agent's name as its meta file records it (`name`, else a `description` that is a bare label such as `stage-events-builder-1`), or undefined.
// The retro reads it to attribute an agent that has no spawn event; a free-text description is not a name and is not stored.
const NAME_RE = /^[A-Za-z0-9._-]{1,80}$/
export function nameOfMeta(meta: unknown): string | undefined {
  if (!isObj(meta)) return undefined
  for (const v of [meta.name, meta.description]) if (typeof v === 'string' && NAME_RE.test(v)) return v
  return undefined
}

function rowOf(line: Obj, sid: string, agentId: string | null, agent?: string): Obj | undefined | 'bad' {
  if (line.type !== 'assistant' || !isObj(line.message) || !isObj(line.message.usage)) return undefined
  const m = line.message
  const u = m.usage
  const cc = isObj(u.cache_creation) ? u.cache_creation : undefined
  const row = {
    v: 1,
    ts: iso(line.timestamp),
    sid,
    agentId,
    ...(agent !== undefined ? { agent } : {}),
    model: typeof m.model === 'string' ? m.model : 'unknown',
    speed: u.speed === 'fast' ? 'fast' : 'standard',
    msgId: typeof m.id === 'string' && m.id !== '' ? m.id : typeof line.uuid === 'string' ? line.uuid : '',
    in: count(u.input_tokens),
    out: count(u.output_tokens),
    think: count(u.thinking_tokens),
    cr: count(u.cache_read_input_tokens),
    cw5m: cc ? count(cc.ephemeral_5m_input_tokens) : count(u.cache_creation_input_tokens),
    cw1h: cc ? count(cc.ephemeral_1h_input_tokens) : 0,
    web: isObj(u.server_tool_use) ? count(u.server_tool_use.web_search_requests) : 0,
  }
  if (row.in + row.out + row.think + row.cr + row.cw5m + row.cw1h + row.web === 0) return undefined
  return row.msgId === '' ? 'bad' : row
}

// ==== the sessions of a run ====

// A run dir D is named after the session that started it. Another session that resumes the run (a second PM after a handoff) is
// recorded in D/sessions/<sid>.json when it first runs a state-changing factory command on D (ATTACH_COMMANDS, called from factory.ts
// main), so the sweep reads its transcripts too. A read (cost, inbox, decisions) never attaches: a session that only looks at a run
// keeps its spend out of the run's.
export const ATTACH_COMMANDS: readonly string[] = ['plan-args', 'plan-write', 'approve', 'start', 'admit', 'sync', 'check', 'integrate', 'mark-merged', 'finish', 'land', 'reap', 'decide', 'crew-decision', 'owns-extend']
const SID_RE = /^[A-Za-z0-9._-]+$/
const safeSid = (s: unknown): s is string => typeof s === 'string' && SID_RE.test(s) && s !== '.' && s !== '..'

/** Records session `sid` as one that ran the run in `dir`, once: D/sessions/<sid>.json is created exclusively and never rewritten.
 * The session D is named after, and a sid that is not a safe file name, are never recorded. Returns whether a record was written. */
export function recordSession(dir: string, sid: string | undefined, by: string, now: Date = new Date()): boolean {
  if (!safeSid(sid) || sid === path.basename(flat(dir)) || !existsSync(flat(dir))) return false
  const p = `${flat(dir)}/sessions/${sid}.json`
  if (existsSync(p)) return false
  mkdirSync(`${flat(dir)}/sessions`, { recursive: true })
  return createExclusive(p, { v: 1, sid, ts: now.toISOString(), by })
}

/** The sessions whose transcripts belong to the run in `dir`: the session D is named after, then each recorded one in name order. */
export function sessionsOf(dir: string): string[] {
  const own = path.basename(flat(dir))
  const out = [own]
  let names: string[]
  try {
    names = readdirSync(`${flat(dir)}/sessions`).sort()
  } catch {
    names = []
  }
  for (const n of names) {
    const s = n.endsWith('.json') ? n.slice(0, -5) : ''
    if (safeSid(s) && !out.includes(s)) out.push(s)
  }
  return out
}

/** Every transcript of every session of the run, main threads first per session; `main` is the first session's main transcript. */
type Transcript = { path: string; sid: string; agentId: string | null; meta: any }
function runTranscripts(dir: string): { main: string | null; list: Transcript[] } {
  const list: Transcript[] = []
  let main: string | null = null
  for (const [i, sid] of sessionsOf(dir).entries()) {
    const tr = transcriptsOf(sid)
    if (i === 0) main = tr.main
    if (tr.main !== null) list.push({ path: tr.main, sid, agentId: null, meta: null })
    for (const a of tr.agents) list.push({ path: a.path, sid, agentId: agentIdOf(a.path), meta: a.meta })
  }
  return { main, list }
}

const agentIdOf = (p: string): string => path.basename(p).replace(/^agent-/, '').replace(/\.jsonl$/, '')

/** Whether the file exists, is not empty and its last byte is not a newline. */
function endsTorn(p: string): boolean {
  let fd: number
  try {
    fd = openSync(p, 'r')
  } catch {
    return false
  }
  try {
    const size = fstatSync(fd).size
    if (size === 0) return false
    const b = Buffer.alloc(1)
    return readSync(fd, b, 0, 1, size - 1) === 1 && b[0] !== 10
  } finally {
    closeSync(fd)
  }
}

/** Reads every transcript of every session of the run in `dir` (sessionsOf) from its cursor and appends the new usage rows to D/usage.jsonl,
 * once per msgId; each row carries the sid of the transcript it came from. Throws StoreBusy when the lock stays busy. */
export function sweep(dir: string, repo?: string, opts: SweepOpts = {}): SweepOut {
  const platform = opts.platform ?? process.platform
  const own = path.basename(flat(dir))
  const keyOf = (p: string): string => (platform === 'win32' ? flat(p).toLowerCase() : flat(p))
  return withLock(
    dir,
    'usage',
    () => {
      const usagePath = `${flat(dir)}/usage.jsonl`
      const cursorPath = `${flat(dir)}/usage-cursor.json`
      // the set of msgIds is loaded once: a lost cursor or a path-case mismatch can then not re-add a row
      const seen = new Set<string>()
      const prior = readJsonl(usagePath).rows.filter((r) => typeof r.msgId === 'string')
      for (const r of prior) seen.add(r.msgId)
      let cursor: Obj = {}
      try {
        const c = readJson(cursorPath)
        if (isObj(c)) cursor = c
      } catch {
        cursor = {}
      }
      const old: Obj = isObj(cursor.files) ? cursor.files : {}
      const files: Obj = {}
      // Claude Code's estimate is per session (the newest cost-state line of each), and the run's is their sum. A cursor written
      // before 0.31.0 holds one ccEstimate, which is the own session's.
      const estimates = new Map<string, { usd: number; ts: number }>()
      const est = (v: unknown): { usd: number; ts: number } | undefined => (isObj(v) && typeof v.usd === 'number' ? { usd: v.usd, ts: typeof v.ts === 'number' ? v.ts : 0 } : undefined)
      if (isObj(cursor.ccEstimates)) {
        for (const [s, v] of Object.entries(cursor.ccEstimates)) {
          const e = est(v)
          if (e !== undefined) estimates.set(s, e)
        }
      } else {
        const e = est(cursor.ccEstimate)
        if (e !== undefined) estimates.set(own, e)
      }
      const tr = runTranscripts(dir)
      const list = tr.list
      const fresh: Obj[] = []
      let bad = 0
      let read = 0
      const take = (text: string, sid: string, agentId: string | null, agent?: string): void => {
        for (const raw of text.split('\n')) {
          const l = raw.endsWith('\r') ? raw.slice(0, -1) : raw
          if (l.trim() === '') continue
          let line: unknown
          try {
            line = JSON.parse(l)
          } catch {
            bad++
            continue
          }
          if (!isObj(line)) {
            bad++
            continue
          }
          if (line.type === 'cost-state' && typeof line.totalCostUSD === 'number' && Number.isFinite(line.totalCostUSD)) {
            const t = Date.parse(String(line.timestamp))
            const ts = Number.isFinite(t) ? t : 0
            const e = estimates.get(sid)
            if (e === undefined || ts >= e.ts) estimates.set(sid, { usd: line.totalCostUSD, ts })
            continue
          }
          const row = rowOf(line, sid, agentId, agent)
          if (row === undefined) continue
          if (row === 'bad') {
            bad++
            continue
          }
          if (seen.has(row.msgId)) continue
          seen.add(row.msgId)
          fresh.push(row)
        }
      }
      for (const t of list) {
        const key = keyOf(t.path)
        let fd: number
        try {
          fd = openSync(t.path, 'r')
        } catch {
          continue
        }
        try {
          const size = fstatSync(fd).size
          const was = isObj(old[key]) && Number.isInteger(old[key].offset) && old[key].offset >= 0 ? old[key].offset : 0
          let committed = was > size ? 0 : was // a shrunk file is read again from its start; the msgId set keeps that harmless
          let pos = committed
          let pending = Buffer.alloc(0)
          const buf = Buffer.alloc(CHUNK)
          while (pos < size) {
            const n = readSync(fd, buf, 0, CHUNK, pos)
            if (n <= 0) break
            pos += n
            pending = Buffer.concat([pending, buf.subarray(0, n)])
            const nl = pending.lastIndexOf(10)
            if (nl >= 0) {
              take(pending.subarray(0, nl + 1).toString('utf8'), t.sid, t.agentId, nameOfMeta(t.meta))
              committed += nl + 1
              pending = pending.subarray(nl + 1)
            }
          }
          if (committed !== was) read++
          files[key] = { offset: committed }
        } finally {
          closeSync(fd)
        }
      }
      // rows first, then the cursor: a crash between the two is repaired by the msgId set
      // a torn tail (a writer died mid-row) is closed with a newline first, so the new rows start on a fresh line
      if (fresh.length > 0) appendFileSync(usagePath, (endsTorn(usagePath) ? '\n' : '') + fresh.map((r) => JSON.stringify(r)).join('\n') + '\n')
      let estimate: { usd: number; ts: number } | null = null
      for (const e of estimates.values()) estimate = estimate === null ? { ...e } : { usd: estimate.usd + e.usd, ts: Math.max(estimate.ts, e.ts) }
      writeJsonAtomic(cursorPath, { files, project: tr.main === null ? null : path.basename(path.dirname(tr.main)), ccEstimate: estimate, ccEstimates: Object.fromEntries(estimates) })
      const out: SweepOut = { rows: fresh.length, files: read, bad, found: list.length }
      // the summary is rebuilt under the same lock, so two sweeps never write one another's older reading over a newer one
      if (repo !== undefined && (fresh.length > 0 || opts.summary === 'always')) {
        try {
          writeSummary(dir, repo, [...prior, ...fresh], list, platform)
        } catch (e) {
          out.summaryError = (e instanceof Error ? e.message : String(e)).slice(0, 300)
        }
      }
      return out
    },
    opts.waitMs === undefined ? {} : { waitMs: opts.waitMs },
  )
}

/** Sweeps, and when the usage lock stays busy reads usage.jsonl as it stands (found is then counted from the transcripts). The result then says `busy`, because usage.jsonl may lag (or, before a first sweep, be missing or partial). budgetVerdict reads it as it stands and accepts the lag (contract-025 section 4), but with no usage.jsonl it sweeps again and throws StoreBusy; crewCost returns null on any busy lock, so the append-only ledger never gets a too-low cost. */
function sweepOrRead(dir: string, repo: string, opts: SweepOpts): SweepOut {
  try {
    return sweep(dir, repo, opts)
  } catch (e) {
    if (!(e instanceof StoreBusy)) throw e
    const out: SweepOut = { rows: 0, files: 0, bad: 0, found: runTranscripts(dir).list.length }
    out.busy = true
    return out
  }
}

// ==== attribution (at read time, so a meta written late is picked up) ====

const usageRows = (dir: string): Obj[] => readJsonl(`${flat(dir)}/usage.jsonl`).rows.filter((r) => typeof r.msgId === 'string')

// The plan's crew slugs, in order.
const slugsOf = (plan: Obj | null): string[] => (plan !== null && Array.isArray(plan.crews) ? plan.crews.filter(isObj).map((c: Obj) => c.slug).filter((s: unknown): s is string => typeof s === 'string') : [])
const crewWorktree = (repo: string, name: string): string => `${flat(repo)}/.claude/worktrees/${name}`

function planOf(dir: string): Obj | null {
  try {
    const p = readJson(`${flat(dir)}/plan.json`)
    return isObj(p) && Array.isArray(p.crews) ? p : null
  } catch {
    return null
  }
}

const HOTFIX_NAME = /^(?:hotfix|fix)(?:-|$)/
/**
 * Pure: true for an agent the PM started directly. It has a recorded name that is no plan crew's (`<slug>-...`) and no hotfix's, and no
 * other rule placed it. `attributor` counts it as `main`; the retro's counting step (retro/problems.ts) uses the same rule on the name its rows record.
 */
export function startedDirectly(name: unknown, slugs: string[]): boolean {
  if (typeof name !== 'string' || name === '') return false
  return !HOTFIX_NAME.test(name) && !slugs.some((s) => name.startsWith(`${s}-`))
}

const BRIEF_BYTES = 262144
// The text of an agent transcript's first user message (its brief), '' when none can be read.
function briefOf(file: string): string {
  let fd: number
  try {
    fd = openSync(file, 'r')
  } catch {
    return ''
  }
  try {
    const buf = Buffer.alloc(Math.min(fstatSync(fd).size, BRIEF_BYTES))
    const n = readSync(fd, buf, 0, buf.length, 0)
    for (const l of buf.subarray(0, n).toString('utf8').split('\n')) {
      let r: unknown
      try {
        r = JSON.parse(l)
      } catch {
        continue
      }
      if (!isObj(r) || r.type !== 'user' || !isObj(r.message)) continue
      const c = r.message.content
      if (typeof c === 'string') return c
      return Array.isArray(c) ? c.map((b) => (isObj(b) && typeof b.text === 'string' ? b.text : '')).join('\n') : ''
    }
    return ''
  } catch {
    return ''
  } finally {
    closeSync(fd)
  }
}

/** Pure: the crew a brief names, by an `Ankur-Crew: <slug>` line, else a `reports/<slug>/` path, when the plan has it. */
export function crewOfBrief(brief: string, slugs: string[]): string | undefined {
  const line = /^Ankur-Crew:[ \t]*(\S+)[ \t]*\r?$/m.exec(brief)?.[1]
  if (line !== undefined) return slugs.includes(line) ? line : undefined
  for (const m of brief.matchAll(/\/reports\/([A-Za-z0-9._-]+)\//g)) if (slugs.includes(m[1])) return m[1]
  return undefined
}

/** Maps each row to a crew slug, `main` or `unattributed`, in the order of contract-025 section 4. */
export function attributor(dir: string, repo: string, slugs: string[], platform: NodeJS.Platform, transcripts: Transcript[] = runTranscripts(dir).list): (row: Obj) => string {
  const plan = new Set(slugs)
  const norm = (p: string): string => {
    const f = flat(p).replace(/\/+$/, '')
    return platform === 'win32' ? f.toLowerCase() : f
  }
  // a crew started under 0.35.0 or older works in truss-<slug>, so every slug has a tree under each name // ankur-allow-truss
  const trees = new Map(slugs.flatMap((s) => CREW_NAME_PREFIXES.map((p): [string, string] => [norm(crewWorktree(repo, `${p}${s}`)), s])))
  const spawns = new Map<string, string>()
  for (const e of readJsonl(`${flat(dir)}/events.jsonl`).rows) if (e.event === 'spawn' && typeof e.agentId === 'string' && typeof e.crew === 'string') spawns.set(e.agentId, e.crew)
  const agents = new Map(transcripts.filter((a) => a.agentId !== null).map((a) => [a.agentId as string, a]))
  const slugOfLabel = (d: unknown): string | undefined => {
    const p = typeof d === 'string' ? parseLabel(d) : undefined
    return p !== undefined && plan.has(p.slug) ? p.slug : undefined
  }
  return (row) => {
    if (row.agentId === null || row.agentId === undefined) return MAIN
    const id = String(row.agentId)
    const a = agents.get(id)
    const meta = isObj(a?.meta) ? a.meta : undefined
    if (a !== undefined && flat(a.path).includes('/subagents/workflows/')) {
      const s = slugOfLabel(meta?.description)
      if (s !== undefined) return s
    }
    const spawned = spawns.get(id)
    if (spawned !== undefined) return spawned
    if (typeof meta?.worktreePath === 'string') {
      const s = trees.get(norm(meta.worktreePath))
      if (s !== undefined) return s
    }
    const s = slugOfLabel(meta?.description)
    if (s !== undefined) return s
    // the brief's Ankur-Crew line or a reports/<crew>/ path
    if (a !== undefined) {
      const b = crewOfBrief(briefOf(a.path), slugs)
      if (b !== undefined) return b
    }
    // no rule placed the agent: a named agent of no crew is one the PM started directly (F-19)
    return startedDirectly(nameOfMeta(meta) ?? row.agent, slugs) ? MAIN : UNATTRIBUTED
  }
}

// ==== pricing ====

const RATES =['inputPerMTok', 'outputPerMTok', 'cacheReadPerMTok', 'cacheWrite5mPerMTok', 'cacheWrite1hPerMTok'] as const
const ratesOk = (v: unknown): v is Record<(typeof RATES)[number], number> => isObj(v) && RATES.every((k) => typeof v[k] === 'number' && Number.isFinite(v[k]) && v[k] >= 0)

// The rates for a model: the longest key of the repo's `pricing` that is a prefix of its id, else Anthropic's list price for that model
// (`bin/list-prices.ts`), its fast rates for a fast row; null when neither prices it. The repo's table wins wherever it prices the
// row, so a repo can set its own rates for any model; a row it leaves unpriced (a model it does not name, or a fast row with no `fast`
// entry) falls back to the list price.
// 0.29.0: a price may carry `longContext: {abovePromptTokens, <rates>}` (Claude Haiku 5.5 bills a request whose prompt is over
// 100,000 tokens at higher rates). A row is one request, and its prompt is all its input tokens: in, cache reads and both cache
// writes. A row over the threshold takes the longContext rates; a fast row never does (no model has both today).
export function ratesFor(pricing: unknown, model: string, fast: boolean, prompt = 0): Record<(typeof RATES)[number], number> | null {
  const own = tableRatesFor(pricing, model, fast, prompt)
  if (own !== null) return own
  const k = listKeyOf(model)
  return k === undefined ? null : entryRates(LIST_PRICES[k], fast, prompt)
}

function tableRatesFor(pricing: unknown, model: string, fast: boolean, prompt: number): Record<(typeof RATES)[number], number> | null {
  if (!isObj(pricing)) return null
  let best: string | undefined
  for (const k of Object.keys(pricing)) if (model.startsWith(k) && (best === undefined || k.length > best.length)) best = k
  return best === undefined ? null : entryRates(pricing[best], fast, prompt)
}

// One price entry's rates for a row: its longContext rates past the threshold, its fast rates for a fast row, else the entry itself.
function entryRates(p: unknown, fast: boolean, prompt: number): Record<(typeof RATES)[number], number> | null {
  const long = !fast && isObj(p) && isObj(p.longContext) ? p.longContext : undefined
  if (long !== undefined) {
    const above = long.abovePromptTokens
    if (typeof above !== 'number' || !Number.isFinite(above) || above < 0) return null
    if (prompt > above) return ratesOk(long) ? long : null
  }
  const r = fast && isObj(p) ? p.fast : p
  return ratesOk(r) ? r : null
}

// The USD of a set of rows (null when any row's model has no price, never 0), its tokens and the models with no price. `out` is priced alone: thinking is assumed to be in it.
function sumOf(rows: Obj[], pricing: unknown): { usd: number | null; tokens: number; unpriced: string[] } {
  let usd = 0
  let tokens = 0
  const unpriced = new Set<string>()
  for (const r of rows) {
    tokens += count(r.in) + count(r.out) + count(r.think) + count(r.cr) + count(r.cw5m) + count(r.cw1h) + count(r.web)
    const fast = r.speed === 'fast'
    const p = ratesFor(pricing, String(r.model), fast, count(r.in) + count(r.cr) + count(r.cw5m) + count(r.cw1h))
    if (p === null) {
      unpriced.add(fast ? `${r.model} (fast)` : String(r.model))
      continue
    }
    usd += (count(r.in) * p.inputPerMTok + count(r.out) * p.outputPerMTok + count(r.cr) * p.cacheReadPerMTok + count(r.cw5m) * p.cacheWrite5mPerMTok + count(r.cw1h) * p.cacheWrite1hPerMTok) / 1e6
  }
  return { usd: unpriced.size > 0 ? null : usd, tokens, unpriced: [...unpriced].sort() }
}

// ==== budgets ====

const scoped = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined)
export const approvedSince = (plan: Obj | null): number | undefined => {
  const t = plan !== null && typeof plan.approvedAt === 'string' ? Date.parse(plan.approvedAt) : NaN
  return Number.isFinite(t) ? t : undefined
}

/**
 * When the run started, in ms: the newest `## Run <start>` heading of D/decisions.md (`factory decide --run`, the run's first step)
 * that is not after the plan's approval, else the approval; undefined when neither says. The cost summary counts from it, so the
 * spend of the planning (the PM, the design engineer, the checkers) is in the run's. Budgets and `factory cost` keep approvedSince.
 */
export function runSince(dir: string, plan: Obj | null): number | undefined {
  const approved = approvedSince(plan)
  let log = ''
  try {
    log = readFileSync(`${flat(dir)}/decisions.md`, 'utf8')
  } catch {
    log = ''
  }
  const starts = [...log.matchAll(/^## Run (\S+)/gm)].map((m) => Date.parse(m[1] ?? '')).filter((n) => Number.isFinite(n) && (approved === undefined || n <= approved))
  return starts.length > 0 ? Math.max(...starts) : approved
}

/** Whether a budget holds the crew `slug` (null: the session, for queue-next) of `plan`. */
export function budgetVerdict(dir: string, repo: string, plan: Obj | null, slug: string | null): BudgetVerdict {
  const cfg = runConfigOf(repo)
  const budget = isObj(cfg.budget) ? cfg.budget : undefined
  if (budget === undefined) return { held: false }
  const sid = path.basename(flat(dir))
  const since = approvedSince(plan)
  const entry = slug !== null && plan !== null && Array.isArray(plan.crews) ? plan.crews.find((c: unknown) => isObj(c) && c.slug === slug) : undefined
  const wt = isObj(entry) && typeof entry.workType === 'string' ? entry.workType : undefined
  const wtLimit = wt !== undefined && isObj(budget.workTypes) && isObj(budget.workTypes[wt]) ? scoped(budget.workTypes[wt].crewUsd) : undefined
  type Check = { scope: 'run' | 'crew' | 'workType' | 'session'; ref: string; base: number; label: string; rows: (all: Obj[], of: (r: Obj) => string) => Obj[] }
  const checks: Check[] = []
  const sessionUsd = scoped(budget.sessionUsd)
  if (sessionUsd !== undefined) checks.push({ scope: 'session', ref: `budget:${sid}:session:session`, base: sessionUsd, label: 'session', rows: (all) => all })
  const runUsd = scoped(budget.runUsd)
  if (runUsd !== undefined && since !== undefined) checks.push({ scope: 'run', ref: `budget:${sid}:run:run`, base: runUsd, label: 'run', rows: (all) => all.filter((r) => Date.parse(String(r.ts)) >= since) })
  const crewUsd = scoped(budget.crewUsd)
  if (slug !== null && (crewUsd !== undefined || wtLimit !== undefined)) {
    const raises = raisesOf(repo, sid)
    const crewLimit = crewUsd === undefined ? undefined : crewUsd + raiseFor(raises, `budget:${sid}:crew:${slug}`)
    const wtLimitRaised = wtLimit === undefined ? undefined : wtLimit + raiseFor(raises, `budget:${sid}:workType:${slug}`)
    const useWt = wtLimitRaised !== undefined && (crewLimit === undefined || wtLimitRaised < crewLimit)
    const limit = (useWt ? wtLimitRaised : crewLimit) as number
    const mine = (all: Obj[], of: (r: Obj) => string): Obj[] => all.filter((r) => of(r) === slug)
    checks.push({ scope: useWt ? 'workType' : 'crew', ref: '', base: limit, label: `crew ${slug}`, rows: mine })
  }
  if (checks.length === 0) return { held: false }
  let done = sweepOrRead(dir, repo, { waitMs: 1000 })
  // busy with no usage.jsonl: the spend is unknown, so never admit. Sweep once more with the store's default wait, then let StoreBusy (exit 2, not admitted) through.
  if (done.busy === true && !existsSync(`${dir}/usage.jsonl`)) done = sweep(dir, repo, {})
  const all = usageRows(dir)
  const raises = raisesOf(repo, sid)
  const slugs = slugsOf(plan)
  if (slug !== null && !slugs.includes(slug)) slugs.push(slug)
  const of = attributor(dir, repo, slugs, process.platform)
  for (const c of checks) {
    const limitUsd = c.ref === '' ? c.base : c.base + raiseFor(raises, c.ref)
    const ref = c.scope === 'session' ? { ref: c.ref } : {}
    if (done.found === 0) return { held: true, scope: c.scope, spentUsd: null, limitUsd, why: `budget: no transcripts found for session ${sid}, so ${c.label} spend is unknown`, ...ref }
    const s = sumOf(c.rows(all, of), cfg.pricing)
    if (s.usd === null) return { held: true, scope: c.scope, spentUsd: null, limitUsd, why: `budget: ${c.label} spend not priced: ${s.unpriced.join(', ')}`, ...ref }
    if (s.usd >= limitUsd) return { held: true, scope: c.scope, spentUsd: s.usd, limitUsd, why: `budget: ${c.label} spent ${Math.round(s.usd * 10000) / 10000} USD, which reached the limit of ${limitUsd} USD`, ...ref }
  }
  return { held: false }
}

function raisesOf(repo: string, sid: string): { ref: string; raiseUsd: number }[] {
  try {
    const r = budgetRaises(repo, sid)
    return Array.isArray(r) ? r : []
  } catch {
    return []
  }
}
const raiseFor = (raises: { ref: string; raiseUsd: number }[], ref: string): number => raises.filter((r) => r.ref === ref && typeof r.raiseUsd === 'number' && Number.isFinite(r.raiseUsd)).reduce((a, r) => a + r.raiseUsd, 0)

// ==== crew cost and the command ====

// ==== the cost summary (D/cost-summary.json, docs/cost-summary.schema.json) ====

export const SUMMARY_FILE = 'cost-summary.json'

type Tally = { tokens: number; usd: number | null }
const bySpend = (a: Tally & { name: string }, b: Tally & { name: string }): number => b.tokens - a.tokens || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
// a row is priced once (sumOf) and added to its role, its model and the run: usd is null from the first unpriced row on, never the priced part alone
const addTo = (t: Tally, a: Tally): void => {
  t.tokens += a.tokens
  t.usd = t.usd === null || a.usd === null ? null : t.usd + a.usd
}

// The role of an agent: its name without the crew slug in front and the `-<n>` of a repeat behind (`floor-view-builder-10` is `builder`), as the retro names it.
function roleOfName(name: string | undefined, crew: string): string {
  if (crew === UNATTRIBUTED) return UNATTRIBUTED
  let n = name ?? ''
  if (n.startsWith(`${crew}-`)) n = n.slice(crew.length + 1)
  n = n.replace(/-\d+$/, '')
  return n === '' ? 'agent' : n
}

// The role of a planning agent: its recorded name, else its agent type without the plugin in front (`ankur:design-engineer` is
// `design-engineer`), else `agent`; the main thread is `main`.
function planningRole(id: string | null, name: string | undefined, type: string | undefined): string {
  if (id === null) return MAIN
  const n = (name ?? '').replace(/-\d+$/, '')
  if (n !== '') return n
  const t = (type ?? '').replace(/^[^:]*:/, '')
  return t === '' ? 'agent' : t
}

/**
 * The run's spend by crew, role and model over the run window (runSince: from the run's `## Run` heading, so the planning counts),
 * rebuilt whole from usage.jsonl. Attribution is `attributor`'s, once per agent (it can read a brief from disk); a row before the
 * plan's approval that no crew owns (the main thread, the design engineer, the checkers) is the `planning` line. A spawn count is the
 * number of distinct agent ids in a crew and role. A level that holds any unpriced row has usd null (sumOf), never 0.
 */
function summaryOf(dir: string, repo: string, usage: Obj[], transcripts: Transcript[], platform: NodeJS.Platform): Obj {
  const pricing = runConfigOf(repo).pricing
  const plan = planOf(dir)
  const since = runSince(dir, plan)
  const approved = approvedSince(plan)
  const rows = since === undefined ? [] : usage.filter((r) => Date.parse(String(r.ts)) >= since)
  const slugs = slugsOf(plan)
  const of = attributor(dir, repo, slugs, platform, transcripts)
  // a plan crew named `planning` keeps its name: the planning line then takes another
  const planning = slugs.includes(PLANNING) ? `${PLANNING}-stage` : PLANNING
  const names = new Map<string, string | undefined>()
  const types = new Map<string, string>()
  for (const e of readJsonl(`${flat(dir)}/events.jsonl`).rows) if (e.event === 'spawn' && typeof e.agentId === 'string' && typeof e.agent === 'string') names.set(e.agentId, e.agent)
  for (const a of transcripts) {
    if (a.agentId === null) continue
    names.set(a.agentId, nameOfMeta(a.meta) ?? names.get(a.agentId))
    if (isObj(a.meta) && typeof a.meta.agentType === 'string') types.set(a.agentId, a.meta.agentType)
  }
  const placed = new Map<string, { crew: string; role: string }>()
  const byCrew = new Map<string, Map<string, Tally & { ids: Set<string> }>>()
  const byModel = new Map<string, Tally>()
  const run: Tally = { tokens: 0, usd: 0 }
  for (const r of rows) {
    const id = r.agentId === null || r.agentId === undefined ? null : String(r.agentId)
    // the main thread runs both before and after the approval, so its place is decided per row; an agent's once
    const before = approved === undefined || Date.parse(String(r.ts)) < approved
    let at = id === null && before ? { crew: planning, role: MAIN } : placed.get(id ?? '')
    if (at === undefined) {
      const crew = of(r)
      const name = id === null ? undefined : names.get(id) ?? (typeof r.agent === 'string' ? r.agent : undefined)
      at = id !== null && before && (crew === MAIN || crew === UNATTRIBUTED) ? { crew: planning, role: planningRole(id, name, types.get(id)) }
        : { crew, role: id === null ? MAIN : roleOfName(name, crew) }
      placed.set(id ?? '', at)
    }
    const roles = byCrew.get(at.crew) ?? new Map()
    byCrew.set(at.crew, roles)
    const cell = roles.get(at.role) ?? { tokens: 0, usd: 0, ids: new Set<string>() }
    roles.set(at.role, cell)
    const m = String(r.model)
    const model = byModel.get(m) ?? { tokens: 0, usd: 0 }
    byModel.set(m, model)
    const a = sumOf([r], pricing)
    for (const t of [cell, model, run]) addTo(t, a)
    if (id !== null) cell.ids.add(id)
  }
  const crews = [...byCrew].map(([crew, roles]) => {
    const total: Tally = { tokens: 0, usd: 0 }
    for (const c of roles.values()) addTo(total, c)
    return { name: crew, ...total, roles: [...roles].map(([role, c]) => ({ name: role, spawns: c.ids.size, tokens: c.tokens, usd: c.usd })).sort(bySpend) }
  }).sort(bySpend)
  const models = [...byModel].map(([model, t]) => ({ name: model, ...t })).sort(bySpend)
  return {
    v: 1,
    at: new Date().toISOString(),
    since: since === undefined ? null : since === approved ? plan?.approvedAt : new Date(since).toISOString(),
    run: { tokens: run.tokens, usd: since === undefined ? null : run.usd },
    models: models.map((m) => ({ model: m.name, tokens: m.tokens, usd: m.usd })),
    crews: crews.map((c) => ({ crew: c.name, tokens: c.tokens, usd: c.usd, roles: c.roles.map((r) => ({ role: r.name, spawns: r.spawns, tokens: r.tokens, usd: r.usd })) })),
  }
}

/** The first way `s` breaks docs/cost-summary.schema.json (v 1: exact keys, integer tokens and spawns, usd a number or null, an RFC 3339 `at`) or the invariant that (a crew's roles add up to the crew, the crews to run.tokens); undefined when it holds. */
export function summaryProblem(s: unknown): string | undefined {
  const keys = (o: unknown, want: string[], what: string): string | undefined =>
    isObj(o) && Object.keys(o).length === want.length && want.every((k) => k in o) ? undefined : `${what} must have exactly the keys ${want.join(', ')}`
  const int = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0
  const usd = (v: unknown): boolean => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0)
  const amount = (o: Obj, what: string): string | undefined => (int(o.tokens) ? (usd(o.usd) ? undefined : `${what} usd is not a number or null`) : `${what} tokens is not an integer`)
  const top = keys(s, ['v', 'at', 'since', 'run', 'models', 'crews'], 'the summary')
  if (top !== undefined || !isObj(s)) return top ?? 'the summary is not an object'
  if (s.v !== 1) return 'v is not 1'
  if (typeof s.at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(s.at) || !Number.isFinite(Date.parse(s.at))) return 'at is not an RFC 3339 time'
  if (s.since !== null && typeof s.since !== 'string') return 'since is not a string or null'
  const runKeys = keys(s.run, ['tokens', 'usd'], 'run')
  if (runKeys !== undefined) return runKeys
  const runAmount = amount(s.run as Obj, 'run')
  if (runAmount !== undefined) return runAmount
  if (!Array.isArray(s.models) || !Array.isArray(s.crews)) return 'models and crews must be arrays'
  for (const m of s.models) {
    const p = keys(m, ['model', 'tokens', 'usd'], 'a model') ?? (typeof m.model === 'string' ? amount(m, `model ${m.model}`) : 'a model has no name')
    if (p !== undefined) return p
  }
  const seen = new Set<string>()
  let total = 0
  for (const c of s.crews) {
    const p = keys(c, ['crew', 'tokens', 'usd', 'roles'], 'a crew') ?? (typeof c.crew === 'string' ? amount(c, `crew ${c.crew}`) : 'a crew has no name')
    if (p !== undefined) return p
    if (seen.has(c.crew)) return `crew ${c.crew} has two lines`
    seen.add(c.crew)
    if (!Array.isArray(c.roles)) return `crew ${c.crew} roles is not an array`
    let roleTokens = 0
    for (const r of c.roles) {
      const q = keys(r, ['role', 'spawns', 'tokens', 'usd'], `a role of ${c.crew}`) ?? (typeof r.role !== 'string' ? 'a role has no name' : !int(r.spawns) ? `role ${c.crew}.${r.role} spawns is not an integer` : amount(r, `role ${c.crew}.${r.role}`))
      if (q !== undefined) return q
      roleTokens += r.tokens
    }
    if (roleTokens !== c.tokens) return `the roles of crew ${c.crew} add up to ${roleTokens}, not ${c.tokens}`
    total += c.tokens
  }
  return total === (s.run as Obj).tokens ? undefined : `the crews add up to ${total} tokens, not run.tokens ${(s.run as Obj).tokens}`
}

// Rebuilds the summary whole and writes it atomically, only after it holds the schema. Called under the usage lock.
function writeSummary(dir: string, repo: string, usage: Obj[], transcripts: Transcript[], platform: NodeJS.Platform): void {
  const s = summaryOf(dir, repo, usage, transcripts, platform)
  const bad = summaryProblem(s)
  if (bad !== undefined) throw new Error(`${SUMMARY_FILE} not written, it breaks docs/cost-summary.schema.json: ${bad}`)
  writeJsonAtomic(`${flat(dir)}/${SUMMARY_FILE}`, s)
}

// A crew start waits this long for the usage lock (at most 1 s): the start itself must stay quick, and a start that finds the lock busy leaves the rewrite to the sweep that holds it.
const START_WAIT_MS = 500

/** Sweeps and rewrites D/cost-summary.json (a crew start). A busy usage lock skips the sweep and the rewrite, never the start, and the result then holds nothing. */
export function refreshSummary(dir: string, repo: string): { summaryError?: string } {
  try {
    const out = sweep(dir, repo, { waitMs: START_WAIT_MS, summary: 'always' })
    return out.summaryError === undefined ? {} : { summaryError: out.summaryError }
  } catch (e) {
    if (e instanceof StoreBusy) return {}
    throw e
  }
}

// The planning has no crew start or finish to rewrite the summary, so the plan-stage commands do (factory.ts main, after the command
// ran): at most once a minute, but always at the plan's write and approval, so the floor shows the planning's spend while it happens.
export const PLAN_STAGE_COMMANDS: readonly string[] = ['decide', 'plan-args', 'plan-write', 'plan-check', 'approve']
const PLAN_STAGE_ALWAYS: readonly string[] = ['plan-write', 'approve']
const PLAN_STAGE_EVERY_MS = 60_000

/** The floor's own refresh (`bin/cost-refresh.ts`, run by the hooks' one-minute heartbeat while the session is active): sweeps and
 * rewrites D/cost-summary.json, so the floor's spend is never more than about a minute behind. The repo is the one the dir sits in
 * (`<repo>/.git/ankur/<sid>`), else --repo (a workspace session's run dir lives outside the repo). Skips a dir with no transcript, and
 * a busy usage lock (the sweep that holds it writes the summary). Prints only whether it swept. */
export function costRefreshOf(f: Flags): Obj {
  const dir = flat(absDirOf(need(f, 'dir')))
  const given = str(f, 'repo')
  const repo = repoOfRunDir(dir) ?? (given === undefined || given === '' ? undefined : flat(given))
  if (repo === undefined) return { swept: false, why: 'no repo for this dir: pass --repo' }
  if (!existsSync(dir)) return { swept: false, why: 'no such dir' }
  if (runTranscripts(dir).list.length === 0) return { swept: false, why: 'no transcript yet' }
  const out = refreshSummary(dir, repo)
  return out.summaryError === undefined ? { swept: true } : { swept: true, summaryError: out.summaryError }
}

/** The repo of an ankur dir laid out as `<repo>/.git/ankur/<sid>` (the main checkout's common dir), else undefined. */
export function repoOfRunDir(dir: string): string | undefined {
  const parts = flat(dir).replace(/\/+$/, '').split('/')
  if (parts.length < 4 || parts.at(-3) !== '.git' || parts.at(-2) !== 'ankur' || (parts.at(-1) ?? '') === '') return undefined
  return parts.slice(0, -3).join('/')
}

/** After a plan-stage command: sweeps and rewrites D/cost-summary.json unless it was written less than a minute ago (plan-write and
 * approve always rewrite it). Skips a dir with no repo to price by or no transcript to read, and a busy usage lock (refreshSummary).
 * Returns whether it swept. */
export function refreshPlanStage(dir: string, repo: string | undefined, command: string, now: number = Date.now()): boolean {
  if (!PLAN_STAGE_COMMANDS.includes(command)) return false
  const d = flat(dir)
  const r = repo === undefined || repo === '' ? repoOfRunDir(d) : flat(repo)
  if (r === undefined || !existsSync(d)) return false
  if (!PLAN_STAGE_ALWAYS.includes(command)) {
    try {
      if (now - statSync(`${d}/${SUMMARY_FILE}`).mtimeMs < PLAN_STAGE_EVERY_MS) return false
    } catch {
      // no summary yet: write the first
    }
  }
  if (runTranscripts(d).list.length === 0) return false
  refreshSummary(d, r)
  return true
}

/** The crew's spend in USD, or null with the reason it can't be priced. The sweep it makes rewrites the cost summary too (a crew finish); a failure to is `summaryError`. */
export function crewCost(dir: string, repo: string, slug: string): { usd: number | null; why?: string; summaryError?: string } {
  const swept = sweepOrRead(dir, repo, { waitMs: 1000, summary: 'always' })
  if (swept.busy === true) return { usd: null, why: 'usage sweep busy' }
  const summaryError = swept.summaryError === undefined ? {} : { summaryError: swept.summaryError }
  const slugs = slugsOf(planOf(dir))
  if (!slugs.includes(slug)) slugs.push(slug)
  const of = attributor(dir, repo, slugs, process.platform)
  const rows = usageRows(dir).filter((r) => of(r) === slug)
  if (rows.length === 0) return { usd: null, why: 'not recorded', ...summaryError }
  const s = sumOf(rows, runConfigOf(repo).pricing)
  return s.usd === null ? { usd: null, why: `not priced: ${s.unpriced.join(', ')}`, ...summaryError } : { usd: s.usd, ...summaryError }
}

function costOf(f: Flags): Obj {
  const dir = flat(absDirOf(need(f, 'dir')))
  const repo = flat(need(f, 'repo'))
  const only = str(f, 'crew')
  const swept = sweepOrRead(dir, repo, { summary: 'always' })
  // a busy first sweep with no prior reading: the spend is unknown, never 0
  const unknown = swept.busy === true && !existsSync(`${dir}/usage.jsonl`) && !existsSync(`${dir}/usage-cursor.json`)
  const pricing = runConfigOf(repo).pricing
  const plan = planOf(dir)
  const slugs = slugsOf(plan)
  if (only !== undefined && !slugs.includes(only)) slugs.push(only)
  const rows = usageRows(dir)
  const of = attributor(dir, repo, slugs, process.platform)
  const since = approvedSince(plan)
  const sinceRows = since === undefined ? [] : rows.filter((r) => Date.parse(String(r.ts)) >= since)
  const run = sumOf(sinceRows, pricing)
  const session = sumOf(rows, pricing)
  const crews: Obj[] = []
  const notRecorded: string[] = []
  for (const s of slugs) {
    if (only !== undefined && s !== only) continue
    const mine = rows.filter((r) => of(r) === s)
    if (mine.length === 0) {
      notRecorded.push(s)
      crews.push({ crew: s, usd: null, why: 'not recorded', tokens: 0 })
      continue
    }
    const x = sumOf(mine, pricing)
    crews.push(x.usd === null ? { crew: s, usd: null, why: `not priced: ${x.unpriced.join(', ')}`, tokens: x.tokens } : { crew: s, usd: x.usd, tokens: x.tokens })
  }
  let estimate: number | null = null
  try {
    const c = readJson(`${dir}/usage-cursor.json`)
    if (isObj(c) && isObj(c.ccEstimate) && typeof c.ccEstimate.usd === 'number') estimate = c.ccEstimate.usd
  } catch {
    estimate = null
  }
  return {
    run: { since: since === undefined ? null : plan?.approvedAt, usd: since === undefined || unknown ? null : run.usd, tokens: run.tokens },
    session: unknown ? { usd: null, why: 'usage sweep busy and no earlier reading exists' } : { usd: session.usd },
    crews,
    unpriced: session.unpriced,
    notRecorded,
    claudeCodeEstimateUsd: estimate,
    sweep: swept,
  }
}

export const COST_COMMANDS: Record<string, (f: Flags) => Obj> = {
  cost: costOf,
}
