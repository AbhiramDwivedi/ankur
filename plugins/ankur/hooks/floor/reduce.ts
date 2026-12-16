// The reducer of the run state: event and message lines, with the plan and the QC verdicts, become
// one run. It folds lines one by one and keeps no line, so its memory depends on the number of
// agents, not on the size of the logs.
// Copied from the ankur web UI's reducer, unchanged except that the agent-type rename is inlined
// (the original imports a Node built-in) and Run carries `messages`.
// Run logs written before the rename name their agents by the old plugin name; OLD is that name.
import { agentLabel, isAgentId, agentRole, agentWords, markerWords, stateWords } from './text.ts'

const OLD = 'truss' // ankur-allow-truss
const NEW = 'ankur'
function agentTypeOf(type: string | null): string | null {
  return type !== null && type.startsWith(`${OLD}:`) ? `${NEW}:${type.slice(OLD.length + 1)}` : type
}

export type MemberState = 'spawned' | 'stalled' | 'tagged' | 'reported' | 'allowance-spent' | 'fetched'
export type ActivityEvent = 'spawn' | 'stall' | 'tag' | 'report' | 'allowance-spent' | 'fetch' | 'incomplete' | 'message'

export interface Member {
  name: string
  type: string | null
  role: string | null // the spawn line's `role`
  model: string | null
  effort: string | null
  state: MemberState
  detail: string | null
  ts: string
  agentId: string | null // the spawn line's agentId
  purpose: string | null // set by the store from the agent files
  task: string | null // set by the store from the session's task descriptions
  activity?: string | null // set by the store from the agent's transcript tail
}
export interface Activity {
  ts: string
  agent: string
  event: ActivityEvent
  text: string
}
export interface Qc {
  verdict: 'PASS' | 'FAIL' | null
  file: string
}
export interface Crew {
  slug: string
  stage: number | null
  verdict: string | null
  status: 'planned' | 'running' | 'merged' | 'dropped' | null
  goal: string | null
  owns: string[]
  projectManager: Member | null
  members: Member[]
  latest: Activity | null
  estAgents: number | null
  stuck: Stuck | null
  qc: Qc | null
  // QC rounds by spawn order: a QC engineer's spawn starts a round when it is the crew's first, or when some other member's
  // spawn (a builder, a tester, a resolver; never a runner) came after the last QC spawn. A re-ask or a no-verdict retry of
  // QC on the same code spawns no one else between, so it stays in the round it re-asks.
  qcRounds: number
}
export interface Stuck {
  kind: 'stalled' | 'idle-project-manager'
  since: string
  minutes: number
  detail: string
}
export interface Goal {
  id: string
  goal: string | null
  approval: 'auto' | 'client' | null
  approvedAt: string | null
}
export interface Skipped {
  file: string
  line: number
  reason: 'json' | 'version'
}
export interface Run {
  goal: string | null
  version: number | null
  approval: 'auto' | 'client' | null
  approvedAt: string | null
  crews: Crew[]
  goals: Goal[]
  messages: { ts: string; from: string; to: string; summary: string }[]
  /** The newest ts of any event line, whatever its crew (main included); null with none. */
  newestEventAt: string | null
  skipped: Skipped[]
}
export interface PlanCrew {
  slug: string
  stage: number | null
  verdict: string | null
  status: Crew['status']
  goal: string | null
  owns: string[]
  estAgents: number | null
}
export interface Plan {
  goal: string | null
  version: number | null
  approval: Run['approval']
  approvedAt: string | null
  crews: PlanCrew[]
  goals: Goal[] // plan.json's goals entries, in file order (the run goal is not among them)
}

const SKIPPED_MAX = 100
const EVENTS = new Set(['spawn', 'stall', 'tag', 'report', 'allowance-spent', 'fetch', 'incomplete'])

interface Stamped extends Activity {
  seq: number // read order, to break a tie on ts
}
interface CrewAcc {
  slug: string
  projectManager: Member | null
  members: Map<string, Member>
  latest: Stamped | null
  lastOf: Map<string, Stamped> // each agent's newest event line in this crew
  stall: StallAcc | null // the crew's newest stall event of a known kind
  qcRounds: number
  workSinceQc: boolean // a non-QC, non-runner member was spawned since the crew's last QC spawn (true before any QC)
  spawned: Set<string> // members whose spawn line was read, so a repeated spawn line of one agent counts once
}

// A successor project manager of crew <slug> is <slug>-<n> with n an integer >= 2 (architecture.md); <slug>-1 is not one.
// Returns the slug a name succeeds, or null when the name is no successor project manager.
function successorBase(name: string): string | null {
  const m = /^(.+)-([1-9][0-9]*)$/.exec(name)
  return m !== null && Number(m[2]) >= 2 ? (m[1] ?? null) : null
}
// `name` is a successor project manager of crew `slug` when it is <slug>-<n> and not itself a plan crew: a plan crew
// phase-2 next to phase is a crew in its own right, so its lines never clear phase's stall.
function follows(name: string, slug: string, planned: { has(slug: string): boolean }): boolean {
  return !planned.has(name) && successorBase(name) === slug
}
interface StallAcc {
  act: Stamped // the stall line's own stamp, compared against lastOf to see if the agent spoke since
  kind: Stuck['kind']
  minutes: number
}
interface Pair {
  ts: string
  from: string
  to: string
  summary: string
  seq: number
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)

function timeOf(ts: string): number {
  const t = Date.parse(ts)
  return Number.isNaN(t) ? -Infinity : t
}

// true when `a` is newer than `b`, or ties it and was read later
function newerOrEqual(a: Stamped, b: Stamped | null): boolean {
  if (b === null) return true
  const ta = timeOf(a.ts)
  const tb = timeOf(b.ts)
  if (ta !== tb) return ta > tb
  return a.seq >= b.seq
}

export interface Reducer {
  event(obj: Record<string, unknown>): 'version' | undefined
  message(obj: Record<string, unknown>): 'version' | undefined
  skip(file: string, line: number, reason: 'json' | 'version'): void
  build(plan: Plan | null, qcFor: (slug: string) => Qc | null): Run
  spawnedBy(agentId: string): string | null // the spawn line's `by` for an agentId; internal to ui-state
  titleOf(label: string): string | null // the card title a `title` event recorded for a workflow label; internal to ui-state
}

export function createReducer(): Reducer {
  const crews = new Map<string, CrewAcc>() // event-named crews, in order of first appearance
  const agentCrew = new Map<string, string>() // agent name -> the first crew whose event lines name it
  const pairs = new Map<string, Pair>() // the newest message of each (from, to) pair
  const skipped: Skipped[] = []
  // successor-shaped name <b>-<n> -> its newest event line (under crew <b>-<n> or crew b). The hook logs a successor
  // project manager's lines under its own crew <b>-<n> (plugins/ankur/hooks/register.ts crewOf), so this is kept outside
  // the crew accumulators; a crew's stall reads the names that follow it (see follows) once the plan is known.
  const successorLatest = new Map<string, Stamped>()
  const spawnBy = new Map<string, string | null>() // agentId -> the spawn line's `by`; read by the store, not published
  const titles = new Map<string, string>() // workflow label -> card title from a `title` event; read by the store, not published
  let seq = 0
  let newestEventAt: string | null = null

  function crewOf(slug: string): CrewAcc {
    let c = crews.get(slug)
    if (c === undefined) {
      c = { slug, projectManager: null, members: new Map(), latest: null, lastOf: new Map(), stall: null, qcRounds: 0, workSinceQc: true, spawned: new Set() }
      crews.set(slug, c)
    }
    return c
  }

  // A member's place among the crew's id-named agents of its role, in the order they first appeared (1 for the first).
  function nthOfRole(acc: CrewAcc, m: Member): number {
    const role = agentRole(m.role, m.type)
    let n = 0
    for (const o of acc.members.values()) {
      if (isAgentId(o.name) && agentRole(o.role, o.type) === role) n++
      if (o === m) break
    }
    return Math.max(n, 1)
  }

  // A crew member's name in words, by name; an agent the crew has no member for is named as the name alone says.
  function spokenName(acc: CrewAcc | undefined, name: string, slug: string): string {
    const m = acc?.members.get(name)
    return agentWords(m === undefined || acc === undefined ? name : agentLabel(name, slug, agentRole(m.role, m.type), nthOfRole(acc, m)), slug)
  }

  function event(obj: Record<string, unknown>): 'version' | undefined {
    if (obj.v !== 1) return 'version'
    const kind = str(obj.event)
    const slug = str(obj.crew)
    const agent = str(obj.agent)
    const ts = str(obj.ts)
    if (kind === 'title') {
      const label = str(obj.label)
      const title = str(obj.title)
      if (label !== null && title !== null && title.trim() !== '') titles.set(label, title.trim())
      return undefined
    }
    if (kind === null || !EVENTS.has(kind) || slug === null || slug === '' || agent === null || agent === '' || ts === null) return undefined
    if (timeOf(ts) !== -Infinity && (newestEventAt === null || timeOf(ts) > timeOf(newestEventAt))) newestEventAt = ts
    if (slug === 'main') return undefined // crew main is never a crew
    const acc = crewOf(slug)
    if (!agentCrew.has(agent)) agentCrew.set(agent, slug)
    let text: string
    let ev: ActivityEvent
    if (kind === 'incomplete') {
      ev = 'incomplete'
      text = stateWords.workflowStopped
    } else {
      const isProjectManager = agent === slug
      let m = isProjectManager ? acc.projectManager : (acc.members.get(agent) ?? null)
      if (m === null) {
        m = { name: agent, type: null, role: null, model: null, effort: null, state: 'spawned', detail: null, ts, agentId: null, purpose: null, task: null }
        if (isProjectManager) acc.projectManager = m
        else acc.members.set(agent, m)
      }
      m.ts = ts
      if (kind === 'spawn') {
        m.type = agentTypeOf(str(obj.type))
        m.role = str(obj.role)
      }
      const who = agentWords(agentLabel(agent, slug, agentRole(m.role, m.type), nthOfRole(acc, m)), slug)
      if (kind === 'spawn') {
        ev = 'spawn'
        m.model = str(obj.model)
        m.effort = str(obj.effort)
        m.agentId = str(obj.agentId)
        if (m.agentId !== null) spawnBy.set(m.agentId, str(obj.by)) // internal: never on Member
        m.state = 'spawned'
        m.detail = null
        text = `${who} ${stateWords.spawned(false)}`
        if (!isProjectManager && !acc.spawned.has(agent)) {
          acc.spawned.add(agent)
          if (m.type === 'ankur:qc-engineer') {
            if (acc.workSinceQc) acc.qcRounds++
            acc.workSinceQc = false
          } else if (m.type !== 'ankur:runner') acc.workSinceQc = true
        }
      } else if (kind === 'stall') {
        ev = 'stall'
        const minutes = typeof obj.minutes === 'number' ? obj.minutes : 0
        m.state = 'stalled'
        m.detail = `${minutes} min`
        text = `${who} ${stateWords.stalled(minutes)}`
      } else if (kind === 'tag') {
        ev = 'tag'
        const tag = str(obj.tag) ?? ''
        m.state = 'tagged'
        m.detail = tag
        text = `${who} ${stateWords.tagged}`
      } else if (kind === 'report') {
        ev = 'report'
        const marker = str(obj.marker)
        m.state = 'reported'
        m.detail = marker
        text = marker === null ? `${who} ${stateWords.reported}` : `${who} ${stateWords.reported} ${markerWords(marker)}`
      } else if (kind === 'allowance-spent') {
        ev = 'allowance-spent'
        m.state = 'allowance-spent'
        m.detail = null
        text = `${who} ${stateWords.allowanceSpent}`
      } else {
        ev = 'fetch'
        const what = str(obj.url) ?? str(obj.query)
        m.state = 'fetched'
        m.detail = what
        text = `${who} ${stateWords.fetched(what ?? '')}`
      }
    }
    const act: Stamped = { ts, agent, event: ev, text, seq: ++seq }
    if (newerOrEqual(act, acc.latest)) acc.latest = act
    if (newerOrEqual(act, acc.lastOf.get(agent) ?? null)) acc.lastOf.set(agent, act)
    // A line of successor project manager <b>-<n> counts for crew b: its own line (agent <b>-<n>) or a spawn by it, logged
    // under crew <b>-<n> (the hook's shape) or under crew b.
    const by = kind === 'spawn' ? str(obj.by) : null
    for (const name of by !== null && by !== agent ? [agent, by] : [agent]) {
      const base = successorBase(name)
      if (base === null || (slug !== name && slug !== base)) continue
      if (newerOrEqual(act, successorLatest.get(name) ?? null)) successorLatest.set(name, act)
    }
    // A spawn also counts as a later event of its `by` agent when that agent is of this crew (its project manager or a
    // member), so a stall clears once the stalled agent spawns someone. main, factory and workflow:* credit no one.
    if (by !== null && by !== agent && by !== 'main' && by !== 'factory' && !by.startsWith('workflow:') && (by === slug || acc.members.has(by))) {
      if (newerOrEqual(act, acc.lastOf.get(by) ?? null)) acc.lastOf.set(by, act)
    }
    if (kind === 'stall' && (obj.kind === 'agent' || obj.kind === 'idle-project-manager') && timeOf(ts) !== -Infinity) {
      const s: StallAcc = { act, kind: obj.kind === 'agent' ? 'stalled' : 'idle-project-manager', minutes: typeof obj.minutes === 'number' && obj.minutes >= 0 ? obj.minutes : 0 }
      if (acc.stall === null || newerOrEqual(act, acc.stall.act)) acc.stall = s
    }
    return undefined
  }

  function message(obj: Record<string, unknown>): 'version' | undefined {
    if ('v' in obj && obj.v !== 1) return 'version'
    const from = str(obj.from)
    const to = str(obj.to)
    const ts = str(obj.ts)
    if (ts === null || (from === null && to === null)) return undefined
    const f = from ?? ''
    const t = to ?? ''
    const p: Pair = { ts, from: f, to: t, summary: str(obj.summary) ?? '', seq: ++seq }
    const key = `${f}\u0000${t}`
    const old = pairs.get(key)
    // the newest of the pair by ts, the later read on a tie: only that one can be a crew's latest activity
    if (old === undefined || newerOrEqual({ ...p, agent: f, event: 'message', text: '' }, { ...old, agent: f, event: 'message', text: '' })) pairs.set(key, p)
    return undefined
  }

  function skip(file: string, line: number, reason: 'json' | 'version'): void {
    if (skipped.length < SKIPPED_MAX) skipped.push({ file, line, reason })
  }

  // The crew's newest stall, while the crew is running and the stalled agent has no later event line.
  function stuckOf(acc: CrewAcc | undefined, status: Crew['status'], planned: { has(slug: string): boolean }): Stuck | null {
    if (acc === undefined || acc.stall === null || status !== 'running') return null
    const s = acc.stall
    if (acc.lastOf.get(s.act.agent) !== s.act) return null
    // An idle-project-manager stall also clears on a later line of a successor project manager; a kind agent stall does not.
    if (s.kind === 'idle-project-manager') {
      for (const [name, succ] of successorLatest) {
        if (succ !== s.act && follows(name, acc.slug, planned) && newerOrEqual(succ, s.act)) return null
      }
    }
    return {
      kind: s.kind,
      since: new Date(timeOf(s.act.ts) - s.minutes * 60_000).toISOString(),
      minutes: s.minutes,
      detail: `${s.act.agent} stalled ${s.minutes} min`,
    }
  }

  function build(plan: Plan | null, qcFor: (slug: string) => Qc | null): Run {
    const planned = new Map<string, PlanCrew>()
    for (const c of plan?.crews ?? []) if (c.slug !== 'main' && !planned.has(c.slug)) planned.set(c.slug, c)
    const order = [...planned.keys()]
    for (const slug of crews.keys()) if (!planned.has(slug)) order.push(slug)

    // A message line belongs to the crew of its from agent, else of its to agent, as the event lines name them.
    // A crew's own slug names its project manager, so a plan crew's slug counts too.
    const resolve = (name: string): string | undefined => agentCrew.get(name) ?? (planned.has(name) ? name : undefined)
    const messageLatest = new Map<string, Stamped>()
    for (const p of pairs.values()) {
      const slug = (p.from !== '' ? resolve(p.from) : undefined) ?? (p.to !== '' ? resolve(p.to) : undefined)
      if (slug === undefined) continue
      const act: Stamped = { ts: p.ts, agent: p.from, event: 'message', text: `${agentWords(p.from, slug)} to ${agentWords(p.to, slug)}: ${markerWords(p.summary)}`, seq: p.seq }
      if (newerOrEqual(act, messageLatest.get(slug) ?? null)) messageLatest.set(slug, act)
    }

    const out: Crew[] = order.map((slug) => {
      const pc = planned.get(slug)
      const acc = crews.get(slug)
      let latest: Stamped | null = acc?.latest ?? null
      const ml = messageLatest.get(slug)
      if (ml !== undefined && newerOrEqual(ml, latest)) latest = ml
      return {
        slug,
        stage: pc?.stage ?? null,
        verdict: pc?.verdict ?? null,
        status: pc?.status ?? null,
        goal: pc?.goal ?? null,
        owns: pc === undefined ? [] : [...pc.owns],
        projectManager: acc?.projectManager === null || acc === undefined ? null : { ...acc.projectManager },
        members: acc === undefined ? [] : [...acc.members.values()].map((m) => ({ ...m })),
        // a spawn of a crew that is finished reads "no report recorded", as its member row does
        latest: latest === null ? null : {
          ts: latest.ts, agent: latest.agent, event: latest.event,
          text: latest.event === 'spawn' && (pc?.status === 'merged' || pc?.status === 'dropped')
            ? `${spokenName(acc, latest.agent, slug)} ${stateWords.spawned(true)}` : latest.text,
        },
        estAgents: pc?.estAgents ?? null,
        stuck: stuckOf(acc, pc?.status ?? null, planned),
        qc: qcFor(slug),
        qcRounds: acc?.qcRounds ?? 0,
      }
    })
    return {
      goal: plan?.goal ?? null,
      version: plan?.version ?? null,
      approval: plan?.approval ?? null,
      approvedAt: plan?.approvedAt ?? null,
      crews: out,
      // the run's first goal as id run, then plan.json's goals entries in file order; [] with no readable plan.json
      goals: plan === null
        ? []
        : [{ id: 'run', goal: plan.goal, approval: plan.approval, approvedAt: plan.approvedAt }, ...plan.goals.map((g) => ({ ...g }))],
      // the newest message of each (from, to) pair, oldest first (the conversation region of the page)
      messages: [...pairs.values()]
        .sort((a, b) => timeOf(a.ts) - timeOf(b.ts) || a.seq - b.seq)
        .map((p) => ({ ts: p.ts, from: p.from, to: p.to, summary: p.summary })),
      newestEventAt,
      skipped: skipped.map((s) => ({ ...s })),
    }
  }

  return { event, message, skip, build, spawnedBy: (id) => spawnBy.get(id) ?? null, titleOf: (l) => titles.get(l) ?? null }
}
