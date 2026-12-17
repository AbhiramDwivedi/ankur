// the five-hour limit reset a wake is armed for, and whether that wake has gone out
export type LimitReset = { resetsAt: string; fired: boolean }

// The factory floor's view model, built from an ankur run dir and trimmed to what the band and the pane draw.
// The contract must be self-contained (no import), so the floor's types live here and hooks/floor/types.ts re-exports them.
export type Status = 'planned' | 'running' | 'merged' | 'dropped' | null

export type StuckView = {
  kind: 'stalled' | 'idle-project-manager'
  minutes: number
  detail: string
  agent: string
}

export type MemberView = {
  name: string
  type: string | null
  model: string | null
  effort: string | null
  state: string
  detail: string | null
}

export type CrewView = {
  slug: string
  stage: number | null
  status: Status
  goal: string | null
  estAgents: number | null
  members: MemberView[]
  qc: 'PASS' | 'FAIL' | null
  counts: { work: number; qc: number; runner: number; retry: number; rounds?: number }
  latest: string | null
  latestTs: string | null
  stuck: StuckView | null
}

export type NeedView = { id: string; kind: string; title: string; session: string; onYes: string; onNo: string; detail: string; ref: string | null }
export type DecisionView = { run: string; time: string; text: string; why: string }
export type AdrView = { file: string; title: string; status: string }
export type DiagramView = { heading: string; lines: string[] | null; source: string }

// <run dir>/cost-summary.json, version 1 (docs/cost-summary.schema.json): spend by model, crew and role. A null usd is unpriced.
export type CostAmount = { tokens: number; usd: number | null }
export type CostSummary = {
  v: 1
  at: string
  since: string | null
  run: CostAmount
  models: Array<{ model: string } & CostAmount>
  crews: Array<{ crew: string; roles: Array<{ role: string; spawns: number } & CostAmount> } & CostAmount>
}

export type FloorView = {
  source: 'run' | 'fixture' | 'none'
  dir: string | null
  goal: string | null
  loadedAt: number
  eventLines: number
  /** ISO time a finished run ended (plan has crews, all merged or dropped), else null. */
  finishedAt: string | null
  /** ISO time the run's plan was approved (the elapsed time counts from it), else null. */
  approvedAt: string | null
  /** The session's own finished run, when the floor follows another live run instead; else null. */
  own?: { dir: string; finishedAt: string } | null
  /** True when the person typed the target (`/floor <dir>`): the floor never moves off it. */
  pinned?: boolean
  crews: CrewView[]
  needs: NeedView[]
  decisions: DecisionView[]
  adrs: AdrView[]
  diagrams: DiagramView[]
  /** The run's cost summary, or null when the file is missing or does not match the pinned shape ("not recorded"). */
  cost: CostSummary | null
  /** The newest ts of any event line of the run (the cost's staleness is read against it), else null. */
  newestEventAt: string | null
  error: string | null
  /** A run whose plan is not approved yet: what its main session is doing before the crews start, else null or absent. */
  setup?: SetupView | null
}

/** What a run does before its crews start, from its `## Run` heading and the main session's main-work event lines. */
export type SetupView = {
  /** ISO time the run started: its `## Run` heading in decisions.md, else its first main-work line; null when neither says. */
  startedAt: string | null
  /** The newest step the run shows: just started, writing the architecture doc, taking the client brief, drafting the plan, or a plan to approve. */
  stage: 'starting' | 'architecture' | 'requirements' | 'plan' | 'approval'
  /** The ankur agents the main session runs that no crew owns, oldest first; `since` is when each started. */
  agents: { type: string; title: string | null; model: string | null; since: string }[]
  /** The question cards put to the client and not closed yet: how many questions, and since when (the oldest card); else null. */
  asking: { questions: number; since: string } | null
  /** ISO time of the newest main-work line, else null. */
  lastAt: string | null
}

export type Tab = 'garden' | 'dashboard' | 'crews' | 'move' | 'decisions' | 'adrs' | 'design'

// The action preview the floor has open: the exact line to put in the prompt box and where the check of it stands.
// `item` is an inbox item's id, or a stuck crew's slug when `verb` is null (a stuck-crew message). `code` is what the
// item's sidecar held when the preview was last checked (null: this session holds none). `refusal` is set only in the
// `refused` state: the engine's cause, or `hook` when a hook kept the line out. `decision` is set only in `resolved`.
export type FillState = 'ready' | 'checking' | 'stuck' | 'draft' | 'resolved' | 'changed' | 'refused' | 'filled'
export type FillView = {
  state: FillState
  line: string
  item: string
  verb: 'approve' | 'reject' | 'answer' | null
  code: string | null
  refusal: 'dialog' | 'no_composer' | 'hook' | null
  decision: string | null
}

// A read of the run that failed after an earlier one worked: the pane keeps the last good numbers and says which read failed
// (`message`, a whole line) and when the last good read was (`goodAt`, ms).
export type ReadLate = { message: string; goodAt: number }

// How the garden draws its picture: pixels where the terminal shows images, half-block cells where it does not.
export type Pictures = 'image' | 'cells'
// Which garden the picture draws: the night garden for a dark terminal, the day garden for a light one.
export type Look = 'dark' | 'light'
// A crew that merged while the floor watched, and when (ms): the garden bursts its petals and the toast says so.
export type Bloomed = { slug: string; at: number }

// what ankur keeps in the session's $.state, so it survives a hot reload of the hooks module;
// the floor's keys hold what its band and pane show
declare module 'claude-code' {
  interface PluginState {
    ankur: {
      limitReset: LimitReset
      view: Shaped<FloorView>
      tab: Shaped<Tab>
      expanded: Shaped<string | null>
      showDone: Shaped<boolean>
      diagram: Shaped<number>
      diagramX: Shaped<number>
      selected: Shaped<string | null>
      preview: Shaped<string | null>
      fill: Shaped<FillView | null>
      readLate: Shaped<ReadLate | null>
      pictures: Shaped<Pictures>
      bloomed: Shaped<Bloomed | null>
      look: Shaped<Look>
    }
  }
}
