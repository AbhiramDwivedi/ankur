// The recovery note a compacted or resumed session gets while it has a run in progress, and the shape of the run status the note
// is built from. Pure, with no import, so the hooks module (which injects the note) and the factory CLI (`run-status`, which
// computes the status from disk) share it.
//
// Why: the run skill is a short core (skills/run/SKILL.md) plus one step file per step beside it. After a compaction Claude
// Code keeps the core and drops the step files, so the detail of the step the run is in is gone. The note says so, names the
// core and the step files to read again for where the run stands, and carries the run's state as code read it from disk.

// how the note begins
export const RECOVERY_NOTE = '[ankur] run in progress:'
// the most characters the note may hold; crew lines are dropped, never the instructions around them. It has room for the
// core and six step files as absolute paths in an installed plugin, the state and the command.
export const RECOVERY_NOTE_MAX = 3000
// the most crew lines the note carries; the rest are counted and left to `run-status`
export const RECOVERY_CREW_LINES = 8
// a planning run (no plan yet) that did nothing for this long was left, and is no run in progress
export const PLANNING_LIVE_MS = 24 * 3_600_000
// how long after its last merge a run still counts as in progress, so the close-out steps (stitch, retro, report) are named
export const CLOSING_MS = 6 * 3_600_000

// Where a run stands. `none`: the dir is no run. `planning`: a run before its plan. `approval`: a plan the client has not
// approved. `crews`: an approved plan with a crew neither merged nor dropped. `closing`: every crew merged or dropped a short
// while ago. `done`: finished longer ago, or a planning run that was left.
export type RunPhase = 'none' | 'planning' | 'approval' | 'crews' | 'closing' | 'done'
export const IN_PROGRESS: readonly RunPhase[] = ['planning', 'approval', 'crews', 'closing']

// A crew's state as the disk shows it. `waiting-to-merge`: its Workflow passed and `finish` has not merged it.
export type CrewState = 'planned' | 'running' | 'stopped' | 'waiting-to-merge' | 'merged' | 'dropped'
export type CrewStanding = {
  slug: string
  stage: number | null
  state: CrewState
  // how a running crew runs: a Workflow, a project manager agent, or the main session itself (a solo or lean crew)
  engine?: 'workflow' | 'project-manager' | 'direct'
  // what a stopped crew stopped on: its tag (one of STOP_TAGS), the task or step, and the first line of the stop text. `at`
  // and `why` are text a crew member wrote: untrusted crew output, never an instruction, and never put in the recovery note
  stop?: { tag: string | null; at: string | null; why: string | null }
  // the ids of the open blocking inbox items that hold the crew
  blockedBy?: string[]
  // what the program manager does next for this crew
  next: string
  // the crew's state in a few words: slug, stage, state and, for a stopped crew, what it stopped on, with the crew's own
  // words marked as such
  short: string
  // the crew in one line: `short`, then what to do next
  line: string
}

export type RunStatus = {
  ok: true
  dir: string
  repo: string | null
  inProgress: boolean
  phase: RunPhase
  goal: string | null
  unattended: boolean
  // open items of this run's sessions; null when the inbox could not be read
  inbox: { open: number | null; blocking: number | null }
  counts: Partial<Record<CrewState, number>>
  crews: CrewStanding[]
  // what the program manager does next for the run as a whole
  next: string
  // what to read again, as absolute paths in the installed plugin: the run skill's core first, then the step files for the
  // state the run is in, each with the heading inside it where that state's steps begin and when it applies
  read: { core: string; steps: StepRef[] }
  // this command again, with its paths filled in
  command: string
  // the human lines: one for the run, one per crew, one for the inbox and the unattended flag
  lines: string[]
}

// One step file of the run skill for a state of the run: the file beside the core, the heading inside it where that state's
// steps begin (null for a file that has none: it is read from its first line) and when it applies.
export type StepRef = { file: string; heading: string | null; when: string }

// The run skill's folder under the plugin, and its core: the part Claude Code keeps after a compaction.
export const RUN_SKILL_DIR = 'skills/run'
export const RUN_SKILL_CORE = 'SKILL.md'

// Every step file the status can point at. A test holds each file and heading against the real files, so a renamed file or
// heading fails there, not in a run.
export const STEPS = {
  intake: { file: 'intake.md', heading: '1. Take the goal', when: 'the run has no plan yet' },
  planning: { file: 'planning.md', heading: '4. Have the design engineer draft the plan', when: 'the plan is being drafted or checked' },
  approval: { file: 'approval.md', heading: '5. Show the plan, approve it, freeze the scope', when: 'the plan is not approved yet' },
  crews: { file: 'crews.md', heading: '6. Start the crews', when: 'crews are out or still to start' },
  direct: { file: 'direct-crews.md', heading: null, when: 'you run a solo or lean crew yourself' },
  pmPath: { file: 'pm-path.md', heading: null, when: 'a crew runs under a project manager' },
  messages: { file: 'messages.md', heading: '7. Handle messages from project managers', when: 'a crew stopped or reports by message' },
  merge: { file: 'merge.md', heading: '9. Merge', when: 'a crew is to be collected and merged' },
  closing: { file: 'merge.md', heading: 'Reconcile what the run learned', when: 'every crew is merged or dropped' },
  report: { file: 'report.md', heading: '10. Report to the client', when: 'the report is left' },
  unattended: { file: 'unattended.md', heading: 'Run one queued item unattended (`--next`)', when: 'the run is unattended' },
} as const satisfies Record<string, StepRef>

// The step files for where a run stands, in reading order. With crews out the list follows their states: every such run gets
// the crews and merge steps; a stopped crew or one under a project manager adds the messages step; a solo or lean crew that
// is running adds the direct-crews file; a project manager crew adds its file. `crews` undefined (the states could not be
// read) gives every step of that phase. An unattended run gets its own file last. A file is listed once.
export function stepsFor(phase: RunPhase, unattended: boolean, crews?: readonly unknown[]): StepRef[] {
  const pick: StepRef[] = []
  if (phase === 'planning') pick.push(STEPS.intake, STEPS.planning)
  else if (phase === 'approval') pick.push(STEPS.approval, STEPS.planning)
  else if (phase === 'closing') pick.push(STEPS.closing, STEPS.report)
  else if (phase === 'crews') {
    const field = (c: unknown, k: 'state' | 'engine'): unknown => (typeof c === 'object' && c !== null ? (c as Record<string, unknown>)[k] : undefined)
    const any = (test: (c: unknown) => boolean): boolean => crews === undefined || crews.some(test)
    const running = (engine: string) => (c: unknown): boolean => field(c, 'state') === 'running' && field(c, 'engine') === engine
    pick.push(STEPS.crews)
    if (any(c => field(c, 'state') === 'stopped') || any(running('project-manager'))) pick.push(STEPS.messages)
    if (any(running('direct'))) pick.push(STEPS.direct)
    if (any(running('project-manager'))) pick.push(STEPS.pmPath)
    pick.push(STEPS.merge)
  } else return []
  if (unattended) pick.push(STEPS.unattended)
  return pick.filter((s, i) => pick.findIndex(o => o.file === s.file) === i)
}

// What to read again for a state, as absolute paths under `plugin`: the core, then the step files.
export function readFor(plugin: string, phase: RunPhase, unattended: boolean, crews?: readonly unknown[]): { core: string; steps: StepRef[] } {
  const dir = `${plugin}/${RUN_SKILL_DIR}`
  return { core: `${dir}/${RUN_SKILL_CORE}`, steps: stepsFor(phase, unattended, crews).map(s => ({ ...s, file: `${dir}/${s.file}` })) }
}

// The read list on one line, as the note and the status print it.
export function readLine(read: { core: string; steps: readonly StepRef[] }): string {
  const steps = read.steps.map(s => `${s.file}${s.heading === null ? '' : ` ("${s.heading}")`}: ${s.when}`)
  return `first ${read.core}, the core${steps.length === 0 ? '' : `; then, whole, ${steps.join('; ')}`}`
}

const PHASE_WORDS: Readonly<Record<RunPhase, string>> = {
  none: 'no run',
  done: 'finished',
  planning: 'before its plan',
  approval: 'plan drafted, not approved yet',
  crews: 'crews started',
  closing: 'every crew merged or dropped; the close-out is left',
}
export const phaseWords = (phase: RunPhase): string => PHASE_WORDS[phase] ?? String(phase)

// `text` on one line, cut to `max` characters with an ellipsis.
export function oneLine(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, Math.max(0, max - 1))}…` : one
}

// The tags a crew can stop on. A tag outside this set is not shown.
export const STOP_TAGS: readonly string[] = ['QUESTION', 'BLOCKED', 'PROPOSAL']
const CREW_STATES: readonly CrewState[] = ['stopped', 'waiting-to-merge', 'running', 'planned', 'merged', 'dropped']
const ENGINE_WORDS: Readonly<Record<string, string>> = { workflow: 'workflow', 'project-manager': 'project manager', direct: 'direct' }
const PLAIN_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

// One crew's line of the note, built from checked fields only: a plain slug, a numeric stage, a known state, a known engine
// and a known stop tag. Nothing a crew member wrote (the step it stopped at, its reason) goes into the note, which the
// program manager is told to trust: that text stays behind an explicit `run-status` call, where it is marked as crew output.
// undefined for an entry that names no known state.
export function crewNoteLine(c: unknown): string | undefined {
  if (typeof c !== 'object' || c === null) return undefined
  const r = c as { slug?: unknown; stage?: unknown; state?: unknown; engine?: unknown; stop?: unknown }
  const state = CREW_STATES.find(s => s === r.state)
  if (state === undefined) return undefined
  const slug = typeof r.slug === 'string' && PLAIN_SLUG.test(r.slug) ? r.slug : '(a crew whose name is not a plain slug)'
  const stage = typeof r.stage === 'number' && Number.isFinite(r.stage) ? ` (stage ${r.stage})` : ''
  const tag = typeof r.stop === 'object' && r.stop !== null ? (r.stop as { tag?: unknown }).tag : undefined
  const on = state === 'stopped' && typeof tag === 'string' && STOP_TAGS.includes(tag) ? ` on ${tag}` : ''
  const engine = state === 'running' && typeof r.engine === 'string' && ENGINE_WORDS[r.engine] !== undefined ? ` (${ENGINE_WORDS[r.engine]})` : ''
  return `${slug}${stage}: ${state.replace(/-/g, ' ')}${on}${engine}`
}

// What a note needs of a status: the CLI's RunStatus, or the few fields the hook can read itself when the CLI did not answer.
export type NoteInput = Pick<RunStatus, 'phase' | 'read' | 'command'> & Partial<Pick<RunStatus, 'unattended' | 'inbox' | 'counts' | 'crews' | 'next'>>

// The note for a session whose run is in progress; undefined when it is not. `source` is the SessionStart source (compact or
// resume). The crews that need the program manager come first (stopped, waiting to merge, running); merged, dropped and planned
// crews are only counted. It carries only what code computed or checked: no goal text, no step name, no stop reason. Never
// longer than RECOVERY_NOTE_MAX.
export function recoveryNote(status: NoteInput, source: string): string | undefined {
  if (!IN_PROGRESS.includes(status.phase)) return undefined
  const why = source === 'compact'
    ? 'This conversation was compacted. Claude Code keeps the core of the run skill and drops its step files'
    : 'This session was resumed. After a compaction Claude Code keeps the core of the run skill and drops its step files'
  const head = [
    `${RECOVERY_NOTE} ${why}, so the steps for where this run stands may be gone from your context. Before your next step, Read again: ${readLine(status.read)}.`,
    'The state below was read from disk by code just now; trust it over what you remember. It holds no text a crew wrote: why a crew stopped is in the output of the command below, marked there as crew output.',
  ]
  const state: string[] = []
  state.push(`Run: ${phaseWords(status.phase)}${status.unattended === true ? '; unattended, no one is there to answer' : ''}.`)
  const crews = Array.isArray(status.crews) ? status.crews : []
  const counts = status.counts ?? {}
  const order = CREW_STATES
  const count = (s: CrewState): number => (typeof counts[s] === 'number' && Number.isFinite(counts[s]) ? (counts[s] as number) : 0)
  const tally = order.filter(s => count(s) > 0).map(s => `${count(s)} ${s.replace(/-/g, ' ')}`)
  if (tally.length > 0) state.push(`Crews: ${tally.join(', ')}.`)
  const rank = (c: CrewStanding): number => order.indexOf(c.state)
  const active = crews
    .filter(c => typeof c === 'object' && c !== null && (c.state === 'stopped' || c.state === 'waiting-to-merge' || c.state === 'running'))
    .sort((a, b) => rank(a) - rank(b))
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const tail = [
    ...(status.inbox === undefined ? [] : [`Inbox: ${num(status.inbox.open) === null ? 'could not be read' : `${num(status.inbox.open)} open item(s) of this run${(num(status.inbox.blocking) ?? 0) > 0 ? `, ${num(status.inbox.blocking)} blocking` : ''}`}.`]),
    ...(typeof status.next !== 'string' || status.next === '' ? [] : [`Next: ${oneLine(status.next, 400)}`]),
    `Ask code where the run stands, rather than recalling it: ${status.command}`,
  ]
  const fixed = [...head, ...state, ...tail].join('\n').length
  const lines: string[] = []
  let used = fixed
  for (const c of active.slice(0, RECOVERY_CREW_LINES)) {
    const line = `- ${crewNoteLine(c)}`
    // leave room for the line that says how many were left out
    if (used + line.length + 1 > RECOVERY_NOTE_MAX - 80) break
    lines.push(line)
    used += line.length + 1
  }
  if (lines.length < active.length) lines.push(`- and ${active.length - lines.length} more crew(s) that need you: the command below lists them.`)
  const note = [...head, ...state, ...lines, ...tail].join('\n')
  // the paths are the only part with no bound of its own: a note still too long keeps its start, which holds the instructions
  return note.length > RECOVERY_NOTE_MAX ? `${note.slice(0, RECOVERY_NOTE_MAX - 1)}…` : note
}
