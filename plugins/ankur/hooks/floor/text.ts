import { GLYPH } from './style.ts'

// two spaces between the parts of a line
const GAP = '  '

// Every English string the floor shows the client.
export const TEXT = {
  tabs: {
    garden: 'Garden', dashboard: 'Dashboard', crews: 'Crews', move: 'Your move', decisions: 'Decisions', adrs: 'ADRs', design: 'Design',
    withCount: (label: string, n: number) => `${label} (${n})`,
  },
  // The dashboard: the pane's first view.
  dashboard: {
    sections: { stages: 'STAGES', crews: 'CREWS', spend: 'SPEND', move: 'YOUR MOVE', decisions: 'LATEST DECISIONS' },
    // the number and slashes a section's name follows: "01 // "
    head: (n: number) => `${String(n).padStart(2, '0')} // `,
    // the label of a section's Button, and the name a screen reader reads for it
    open: (tab: string) => `Open ${tab}`,
    reading: 'reading',
    stage: (n: number, of: number) => `Stage ${n} of ${of}`,
    elapsed: (h: number, m: number) => `${h > 0 ? `${h}h ` : ''}${m}m in`,
    asOf: (time: string) => `as of ${time}`,
    older: "(older than the crews' events)",
    waiting: 'WAITING ON YOU',
    notPriced: 'not priced',
    plusNotPriced: (amount: string) => `${amount} + not priced`,
    noUsage: 'No usage yet',
    spendNone: 'Spend not recorded yet. The cost meter writes it at the next planning step or crew start.',
    tok: 'tok',
    total: 'Total',
    rollup: (n: number) => `+${n} crews`,
    // the whole line a section ends in when its rows cannot hold every item: `what` names the items ("crews"), or is empty
    more: (n: number, what: string, key: string, tab: string) => `+${n} more${what === '' ? '' : ` ${what}`}${GAP}${key}: ${tab}`,
    crewsWord: 'crews',
    now: 'now:',
    cols: { crew: 'crew', agents: 'agents', qc: 'QC', checks: 'checks', cost: 'cost', now: 'now' },
    progress: { spawned: 'spawned', working: 'working', reported: 'reported' },
    // the short form, drawn when the pane's rows cannot hold the frame, the five heads and the footer: a word or two beside each head
    short: { spendNone: 'not recorded', moveEmpty: 'nothing waits', decisions: (n: number) => `${n} recorded`, decisionsNone: 'none yet',
      // the stuck crews named in 02's summary: the first one, and how many more
      stuckNamed: (n: number, slug: string) => `${n} stuck: ${slug}${n > 1 ? ` +${n - 1}` : ''}`,
      // the failed re-read and the unfocused pane, each in a few words, where the short form has no line of its own for them
      readLate: (time: string) => `read failed, as of ${time}`, focusHint: 'ctrl+x tab: use the floor' },
    // the line under the header when a later read of the run failed: the numbers shown are the last good read's
    readLate: (message: string, time: string) => `${message}. These numbers are as of ${time}.`,
    outsideCrews: 'Outside crews',
    spawns: (n: number) => `${n} ${n === 1 ? 'spawn' : 'spawns'}`,
    tokens: (n: number) => `${n.toLocaleString('en-US')} tok`,
    usd: (usd: number | null) => (usd === null ? 'not priced' : `$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`),
    otherModel: 'Other model',
  },
  // A run before its crews: what its main session is doing (hooks/floor/setup.ts words it)
  setup: {
    stage: {
      starting: 'starting', architecture: 'writing the architecture doc', requirements: 'taking the client brief', plan: 'drafting the plan',
      approval: 'plan ready for your approval',
    } as Record<'starting' | 'architecture' | 'requirements' | 'plan' | 'approval', string>,
    head: (stage: string, elapsed: string | null) => `Setting up: ${stage}${elapsed === null ? '' : `, ${elapsed}`}`,
    asking: (n: number, at: string) => `Waiting on you: ${n === 1 ? 'a question' : n === 0 ? 'questions' : `${n} questions`} asked at ${at}`,
    askingShort: (n: number) => (n === 1 ? '1 question for you' : `${n === 0 ? '' : `${n} `}questions for you`),
    agent: (who: string, title: string | null, at: string) => `${who}${title === null ? '' : `: ${title}`}, since ${at}`,
    agents: (n: number) => `${n} ${n === 1 ? 'agent' : 'agents'} working`,
    noAgent: 'No agent is working right now.',
    crewsLater: 'The crews show here once you approve the plan.',
  },
  band: { name: 'ankur', noGoal: '(no goal)', floor: '/floor', notStarted: 'not started', stage: (n: number, of: number, waiting: boolean) => `stage ${n} of ${of}${waiting ? ', not started' : ''}`, planning: 'planning', live: 'live run', allMerged: (n: number) => `all ${n} merged`, lastFinished: (date: string) => `last run finished ${date}` },
  running: 'running',
  stuck: 'stuck',
  needYou: 'need you',
  merged: 'merged',
  months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  noRun: 'No ankur run in this repo.',
  noRunHint: 'Start one with /ankur:run, or open one with /floor <run dir>.',
  noRunOpen: 'No run open.',
  readFailed: (path: string, reason: string) => `Could not read ${path}: ${reason}`,
  noSuchFolder: 'no such folder',
  noPlanFile: 'no run in it (no plan.json, decisions.md or brief.json)',
  commandUnreadable: (reason: string) => `Factory floor could not read the run: ${reason}`,
  focusHint: 'The floor does not have the keys. Press ctrl+x tab to use the floor: twice from the prompt, once from the band.',
  reading: 'Reading the run…',
  openAgain: 'Open it again with /floor <run dir> once the file is back.',
  finished: (date: string) => `finished ${date}`,
  // the pane's line when it shows the repo's live run and this session's own run is over
  yourRunFinished: (date: string) => `your run finished ${date}`,
  toast: { filled: 'Line put in your prompt box', bloomed: (slug: string) => `${slug} bloomed: merged` },
  // The garden: the run as a hillside, a plant per crew, the summit as done.
  garden: {
    alt: (merged: number, total: number) => `The run as a garden: ${merged} of ${total} crews in bloom`,
    phase: {
      seed: 'seed', growing: 'growing', bud: 'QC passed', red: 'QC failed', bloom: 'in bloom', composted: 'composted',
      frozen: (min: number) => `stuck ${min}m`,
    },
    stage: (n: number | null, state: 'bloom' | 'growing' | 'ahead') =>
      `${n === null ? 'NO STAGE' : `STAGE ${n}`} · ${state === 'bloom' ? 'IN BLOOM' : state === 'growing' ? 'GROWING' : 'NOT STARTED'}`,
    doneHead: 'WHAT GOT DONE',
    // the head of the tallies while the run is planning, and its one step's label
    soFarHead: 'SO FAR',
    planningStage: 'PLANNING · GROWING',
    allBloom: 'Every crew is in bloom',
    tally: { bloom: (n: number) => `${n} in bloom`, qc: (n: number) => `${n} QC ${n === 1 ? 'pass' : 'passes'}`,
      decisions: (n: number) => `${n} ${n === 1 ? 'decision' : 'decisions'}`, adrs: (n: number) => `${n} ${n === 1 ? 'ADR' : 'ADRs'}`,
      composted: (n: number) => `${n} composted`, spent: (usd: string) => `${usd} spent`, spentWithPlanning: (usd: string) => `${usd} spent, planning included`, since: (time: string) => `since you approved the plan at ${time}`,
      spentPlanning: (usd: string) => `${usd} spent on planning`, sinceStart: (time: string) => `since the run started at ${time}`, nothingYet: 'Nothing recorded yet.' },
    needs: (n: number) => `${n} ${n === 1 ? 'lantern' : 'lanterns'}: waiting on you`,
    hint: "Press a crew's name to open it.",
    legend: 'Leaves: purple Opus · teal Sonnet · gold Haiku · pink Fable',
  },
  // The action preview. A message is a bold head and a plain tail. A line is only ever put in the prompt box, never sent.
  preview: {
    lead: 'Puts this line in your prompt box. Nothing is sent until you press Enter there.',
    confirm: 'Confirm', cancel: 'Cancel', done: 'Done', close: 'Close', again: 'Try again', check: 'Check again',
    // `subject` is an inbox item's id, or null when the line is a stuck-crew message and only the prompt box is checked
    checking: (subject: string | null) => `Checking ${subject === null ? 'your prompt box' : `item ${subject}`}…`,
    stuck: (subject: string | null) => ({
      head: `Could not check ${subject === null ? 'your prompt box' : `item ${subject}`} in time.`,
      tail: 'Nothing was put in your prompt box.',
    }),
    resolved: (id: string, decision: string) => ({ head: `Item ${id} was already resolved (${decision}).`, tail: 'Nothing was put in your prompt box.' }),
    changed: 'The code changed since you opened this. Check the line again.',
    draft: { head: 'Your prompt box has text in it.', tail: 'The floor will not replace it. Clear it, or copy the line below.' },
    refused: {
      dialog: { head: 'A dialog holds the keys.', tail: 'Close it, then press Confirm again.' },
      no_composer: { head: 'This session has no prompt box.', tail: 'Copy the line below.' },
      hook: { head: 'The prompt box did not take the line.', tail: 'Copy it below.' },
    },
    typeCode: (code: string) => `Then type the code: ${code}`,
    typeCodeAnswer: (code: string) => `Then type the code ${code}, a space, and your answer.`,
    noCode: "This item's code is not in this session. Type the code from its escalation message.",
    filled: (line: string) => `In your prompt box: ${line}`,
    filledNextCode: 'Type the code at the end of the line, then press Enter.',
    filledNext: 'Your prompt box has the keys now: press Enter there to send it.',
    typeAnswer: 'Then type your answer after the code.',
    filledAnswer: 'Type your answer at the end of the line, then press Enter.',
    noCodeAnswer: "This item's code is not in this session. Type the code from its escalation message, then your answer after it.",
  },
  sample: 'sample data',
  crews: {
    unplanned: 'Not yet staged',
    stage: 'Stage',
    tally: (merged: number, of: number) => `${merged} of ${of} merged`,
    // a crew with no agent counts: finished crews never recorded one, a planned or running one has not started
    noCounts: (status: string | null) => (status === 'merged' || status === 'dropped' ? 'agents not recorded' : 'not started'),
    agents: (n: number) => `${n} ${n === 1 ? 'agent' : 'agents'}`,
    qcRounds: (n: number) => `${n} QC ${n === 1 ? 'round' : 'rounds'}`,
    checkRuns: (n: number) => `${n} ${n === 1 ? 'check run' : 'check runs'}`,
    retries: (n: number) => `${n} ${n === 1 ? 'retry' : 'retries'}`,
    qcVerdict: 'QC',
    none: 'No crews planned in this run yet.',
    noStatus: '-',
    goal: (title: string) => `Goal: ${title}`,
    // the one line every check run of a crew folds into, in the detail
    checkRunsLine: (n: number, last: string | null) => `check runs${GAP}${n}${last === null ? '' : `${GAP}last reported ${last}`}`,
    fold: 'Fold finished stages',
    // the summary line the folded finished stages draw; `show` follows it as the toggle's own word, after its hotkey
    // `label` is the finished stages as ranges ("0–1, 3"), `plural` whether it names more than one stage
    folded: (label: string, plural: boolean, crews: number) =>
      `${GLYPH.merged} ${plural ? 'Stages' : 'Stage'} ${label} finished${GAP}${crews} ${crews === 1 ? 'crew' : 'crews'} merged`,
    show: 'Show',
  },
  move: {
    empty: 'Nothing needs you. Stuck crews and questions for you show here.',
    idGap: '  ',
    // an inbox item's kind in words, never the raw kind
    kind: (k: string) => (k === 'client-trigger' ? 'Plan approval' : k === 'client-question' ? 'Question' : 'Inbox item'),
    ifApprove: (onYes: string) => `If you approve: ${onYes}`,
    ifReject: (onNo: string) => `If you reject: ${onNo}`,
    approve: 'Approve',
    reject: 'Reject',
    own: 'Answer in my own words',
    inSession: 'Resolve this one in the session with /ankur:inbox.',
  },
  decisions: {
    empty: 'No decisions recorded in this run yet.',
    cut: (shown: number, total: number) => `Showing the newest ${shown} of ${total}. All are in decisions.md in the run folder.`,
    why: (why: string) => `Why: ${why === '' ? 'not recorded' : why}`,
  },
  adrs: { empty: "This run added or changed no ADRs. The plan's crews own no file in the ADR folder." },
  design: {
    empty: 'The architecture doc has no mermaid diagrams.',
    none: 'No diagram.',
    prev: 'Previous',
    next: 'Next',
    position: (at: number, of: number) => `Diagram ${at} of ${of}`,
    // above a diagram the pane could not draw as box art
    list: 'Drawn as a list: the diagram is wider than the pane.',
  },
} as const

// A model id as its family in words ("claude-opus-4-7" is "Opus"), never the raw id.
export function modelFamily(model: string): string {
  const family = /(opus|sonnet|haiku)/i.exec(model)?.[1]
  return family === undefined ? TEXT.dashboard.otherModel : `${family[0]!.toUpperCase()}${family.slice(1).toLowerCase()}`
}

// A text without its leading `[goal-id] ` prefix.
export const withoutGoalId = (t: string): string => t.replace(/^\[[a-z0-9-]+\] /i, '')

// A title cut at a word boundary to at most `max` cells, ending in an ellipsis; a title already cut (it ends in one) is cut again from its text.
export function cutAtWord(title: string, max: number): string {
  const chars = [...title.replace(/…$/, '')]
  const cut = title.endsWith('…')
  if (chars.length + (cut ? 1 : 0) <= max) return title
  let keep = Math.min(chars.length, max - 1)
  if (chars.length > keep && chars[keep] !== ' ') {
    const space = chars.slice(0, keep).lastIndexOf(' ')
    if (space > 0) keep = space
  }
  return `${chars.slice(0, keep).join('').trimEnd()}…`
}

const ROLE_WORDS: Record<string, string> = { builder: 'builder', tester: 'test writer', qc: 'QC engineer', ux: 'UX engineer', planner: 'planner', writer: 'writer', stress: 'stress tester' }

const ROLE_OF_TYPE: Record<string, string> = {
  'ankur:builder': 'builder', 'ankur:test-writer': 'tester', 'ankur:qc-engineer': 'qc', 'ankur:ux-engineer': 'ux',
  'ankur:planning-engineer': 'planner', 'ankur:writer': 'writer', 'ankur:stress-engineer': 'stress', 'ankur:runner': 'runner',
}

// An agent's role key: the spawn line's `role` when it is a known one, else the one its agent type stands for; null when neither says.
export function agentRole(role: string | null, type: string | null): string | null {
  if (role !== null && (role === 'runner' || role in ROLE_WORDS)) return role
  return (type !== null ? ROLE_OF_TYPE[type] : undefined) ?? null
}

// An agent name that is the engine's agent id (a long hex word), not a name a person gave.
export const isAgentId = (name: string): boolean => /^[0-9a-f]{12,}$/.test(name)

// The name an id-named agent is shown under: `<slug>-<role>[-n]`, `n` its place among the crew's agents of that role (the first has none).
// A name that is not an id, or an agent with no known role, keeps its name.
export function agentLabel(name: string, slug: string, role: string | null, nth: number): string {
  if (!isAgentId(name) || role === null) return name
  return nth > 1 ? `${slug}-${role}-${nth}` : `${slug}-${role}`
}

// An internal agent name in words: `<slug>` is the project manager, `<slug>-builder-2` is `builder 2`, a runner is `a check run`.
// An agent id with no known role is `an agent`. Any other name is kept as it is.
export function agentWords(name: string, slug: string): string {
  if (name === slug) return 'project manager'
  if (!name.startsWith(`${slug}-`)) return isAgentId(name) ? 'an agent' : name
  const [role = '', n] = name.slice(slug.length + 1).split(/-(?=\d+$)/)
  if (role === 'runner' && n !== undefined) return 'a check run'
  const word = ROLE_WORDS[role]
  return word === undefined ? name : n === undefined ? word : `${word} ${n}`
}

// An event or member state in words.
export const stateWords = {
  spawned: (finished: boolean) => (finished ? 'no report recorded' : 'working'),
  stalled: (min: number) => `stalled ${min} min`,
  tagged: 'sent a message',
  reported: 'reported',
  allowanceSpent: 'used up its retries',
  fetched: (what: string) => `fetched ${what}`,
  workflowStopped: 'a workflow run stopped before it finished',
}

// A member's state in words, for its line in a crew's detail. `detail` is what the reducer kept with the state: the stall in minutes,
// the fetched address or query. `finished`: the crew is merged or dropped.
export function memberStateWords(state: string, detail: string | null, finished: boolean): string {
  if (state === 'spawned') return stateWords.spawned(finished)
  if (state === 'stalled') {
    const min = /(\d+) min/.exec(detail ?? '')?.[1]
    return min === undefined ? 'stalled' : stateWords.stalled(Number(min))
  }
  if (state === 'tagged') return stateWords.tagged
  if (state === 'reported') return stateWords.reported
  if (state === 'allowance-spent') return stateWords.allowanceSpent
  if (state === 'fetched') return stateWords.fetched(detail ?? '')
  return state
}

// Report markers that are a bare token, in words.
const MARKER_WORDS: Record<string, string> = { STRESSTEST: 'stress test finished' }

// A report marker as the client reads it: with a `VERDICT:` the first PASS or FAIL after it alone, heading lines skipped.
export function markerWords(marker: string): string {
  const body = marker.split('\n').filter(l => !/^\s*#/.test(l)).join('\n')
  const at = body.search(/VERDICT:/)
  if (at < 0) return MARKER_WORDS[marker.trim()] ?? marker
  return /\b(PASS|FAIL)\b/.exec(body.slice(at + 'VERDICT:'.length))?.[1] ?? marker
}

// The counts parts in lines of at most `width` cells, a part never split: a count's number and its noun stay together.
export function lineUp(parts: string[], width: number, gap = 2): string[][] {
  const lines: string[][] = []
  let used = 0
  for (const p of parts) {
    const w = [...p].length
    if (lines.length === 0 || used + gap + w > width) { lines.push([p]); used = w } else { lines[lines.length - 1]!.push(p); used += gap + w }
  }
  return lines
}

