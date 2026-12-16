// View builders. They take the resolved elements and plain data and callbacks, never `$`
// (the engine's module scan refuses a function handed `$`), so the hooks resolve and pass down.
// The band and each tab live in view/*; this file keeps the pane frame, the glance and the shared helpers.
import type { Elements } from 'claude-code'
import type { Bloomed, CrewView, FloorView, Pictures, ReadLate, Tab } from './types.ts'
import type { FillView } from '../../types/index.d.ts'
import type { Verb } from './actions.ts'
import { GLYPH, HOTKEY, TONE, VERDICT_TONE, WIDTH } from './style.ts'
import { TEXT, cutAtWord } from './text.ts'
import { band } from './view/band.tsx'
import { crews } from './view/crews.tsx'
import { move } from './view/move.tsx'
import { decisions } from './view/decisions.tsx'
import { adrs } from './view/adrs.tsx'
import { design } from './view/design.tsx'
import { dashboard } from './view/dashboard.tsx'
import { garden } from './garden/view.tsx'
import { setup } from './view/setup.tsx'
import { setupOf } from './setup.ts'

export { band }

export type El = Elements['terminal']

// two spaces between the parts of a line, in the band and the pane
export const GAP = '  '

export const TABS: { id: Tab; label: string; hotkey: string }[] = [
  { id: 'garden', label: TEXT.tabs.garden, hotkey: HOTKEY.tabs.garden },
  { id: 'crews', label: TEXT.tabs.crews, hotkey: HOTKEY.tabs.crews },
  { id: 'move', label: TEXT.tabs.move, hotkey: HOTKEY.tabs.move },
  { id: 'decisions', label: TEXT.tabs.decisions, hotkey: HOTKEY.tabs.decisions },
  { id: 'adrs', label: TEXT.tabs.adrs, hotkey: HOTKEY.tabs.adrs },
  { id: 'design', label: TEXT.tabs.design, hotkey: HOTKEY.tabs.design },
]

const done = (c: CrewView) => c.status === 'merged' || c.status === 'dropped'
export const glyph = (c: CrewView): string =>
  c.stuck ? GLYPH.stuck : c.status === 'merged' ? GLYPH.merged : c.status === 'dropped' ? GLYPH.dropped : c.status === 'running' ? GLYPH.running : GLYPH.planned

export interface StageSum { stage: number | null; crews: CrewView[]; glyph: string }

export function stagesOf(crews: CrewView[]): StageSum[] {
  const by = new Map<number | null, CrewView[]>()
  for (const c of crews) {
    const list = by.get(c.stage) ?? []
    list.push(c)
    by.set(c.stage, list)
  }
  return [...by.entries()]
    .sort(([a], [b]) => (a ?? 1e9) - (b ?? 1e9))
    .map(([stage, list]) => ({
      stage, crews: list,
      glyph: list.some(c => c.stuck) ? GLYPH.stuck : list.some(c => c.status === 'running') ? GLYPH.running
        : list.every(done) ? GLYPH.merged : GLYPH.planned,
    }))
}

// The stage timeline the glance view draws, with runs of finished stages and runs of planned stages folded: "S0–S14 ✓  S15 ●  S16–S19 ○".
export function timeline(crews: CrewView[]): string {
  const items: { from: string; to: string; glyph: string }[] = []
  for (const s of stagesOf(crews)) {
    const name = s.stage === null ? 'S?' : `S${s.stage}`
    const last = items[items.length - 1]
    if ((s.glyph === GLYPH.merged || s.glyph === GLYPH.planned) && last?.glyph === s.glyph) last.to = name
    else items.push({ from: name, to: name, glyph: s.glyph })
  }
  return items.map(i => `${i.from === i.to ? i.from : `${i.from}${GLYPH.range}${i.to}`} ${i.glyph}`).join(GAP)
}

// Where the run stands, in words for the band: the first stage not yet finished, by the same number the pane's header, the
// Crews tab and the garden give it ("stage 1 of 4" for the plan's stage 1 of four), and ", not started" while none of its
// crews has begun. Null once every stage is done (the band then says all merged), with no crews, or for crews with no stage.
export function stageWords(crews: CrewView[]): string | null {
  const list = stagesOf(crews)
  const cur = list.find(s => s.glyph !== GLYPH.merged)
  if (cur === undefined || cur.stage === null) return null
  const waiting = cur.crews.every(c => c.status === 'planned' && c.stuck === null)
  if (list.length === 1) return waiting ? TEXT.band.notStarted : null
  return TEXT.band.stage(cur.stage, list.length, waiting)
}

export interface Counts { running: number; stuck: number; merged: number; total: number; needs: number }
export const countsOf = (v: FloorView): Counts => ({
  running: v.crews.filter(c => c.status === 'running').length,
  stuck: v.crews.filter(c => c.stuck).length,
  merged: v.crews.filter(c => c.status === 'merged').length,
  total: v.crews.length,
  needs: v.needs.length + v.crews.filter(c => c.stuck).length,
})

export interface PaneCalls {
  onTab: (t: Tab) => void
  onToggle: (slug: string) => void
  onToggleDone: () => void
  // confirm of a preview, or its check again or try again: the floor re-reads the item and the prompt box, then puts the
  // line in the prompt box. It never sends anything
  onAct: (line: string) => void
  onDiagram: (i: number) => void
  // the diagram's first visible column, set absolute (the diagram view clamps it)
  onDiagramX: (x: number) => void
  // open the preview of a stuck-crew message, or close any open preview with null
  onPreview: (line: string | null) => void
  // open the preview of an inbox action on one item: the floor reads the item's code and builds the line
  onPickInbox: (verb: Verb, id: string) => void
  // select one Your move item by its id, or none with null
  onSelect: (id: string | null) => void
  // open one crew on the Crews tab, expanded: a press on its name under the garden
  onOpenCrew: (slug: string) => void
}

export interface PaneData {
  view: FloorView
  tab: Tab
  expanded: string | null
  showDone: boolean
  diagram: number
  diagramX: number
  selected: string | null
  // the line whose preview is open
  preview: string | null
  // the open preview's state, for the line in `preview`
  fill: FillView | null
  // a failed read after a good one: the dashboard keeps the last numbers and says which read failed
  late?: ReadLate | null
  isFocused: boolean
  columns: number
  // the pane's body rows (scroll.bodyRows), which the dashboard shares between its sections; absent, it shows everything
  rows?: number
  // one sideways scroll step, in columns
  scrollStep: number
  // how the garden draws its picture, the crew that just bloomed, the time it is drawn at (ms), and the cell size in pixels when known
  pictures: Pictures
  bloomed: Bloomed | null
  nowMs: number
  cellPixels?: { width: number; height: number }
}

// A crew's agents, QC rounds, check runs and retries, counted once for every view that shows them. The loader counts a QC engineer named
// `-2` or later as a retry; it is a QC round, so the QC rounds are the QC members, and that round is taken out of the retries.
export function crewCounts(c: CrewView): { agents: number; qc: number; checks: number; retries: number; spawned: number } {
  const n = c.counts
  const qc = Math.max(c.members.filter(m => m.type === 'ankur:qc-engineer').length, n.qc)
  const asRetry = Math.max(0, qc - n.qc)
  const retries = Math.max(0, n.retry - asRetry)
  return { agents: n.work + retries, qc, checks: n.runner, retries, spawned: n.work + n.retry + n.qc + n.runner }
}

// What a crew with no counts says in the counts' place: only a planned, merged or dropped crew says it. A running or stuck crew is at work,
// so it says nothing there ("not started" would contradict its state and its latest event). Null when it says nothing.
export const noCountsWord = (c: CrewView): string | null => (c.stuck || c.status === 'running' ? null : TEXT.crews.noCounts(c.status))

// The members the counts above count: the view's members lead with the project manager, which no count includes.
export const agentMembers = (c: CrewView): CrewView['members'] => c.members.slice(c.members.length - crewCounts(c).spawned)

export const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, Math.max(1, n - 1))}${GLYPH.ellipsis}` : t)

// A string with its whole-word PASS and FAIL drawn bold in their tones; the words stay in place. Put the result inside a Text.
export function verdictText(el: El, text: string) {
  const { Text } = el
  return text.split(/\b(PASS|FAIL)\b/).flatMap((part, i) =>
    part === 'PASS' || part === 'FAIL'
      ? [<Text key={i} bold color={VERDICT_TONE[part]}>{part}</Text>]
      : part === '' ? [] : [part])
}

// The counts after the title: merged of all and running, the stuck count in the attention tone; a finished run says so instead.
function headerCounts(el: El, v: FloorView) {
  const { Box, Text } = el
  if (v.finishedAt !== null) return <Text color={TONE.done}>{TEXT.finished(v.finishedAt.slice(0, 10))}</Text>
  const n = countsOf(v)
  return (
    <Box flexDirection="row" columnGap={2}>
      <Text>{TEXT.crews.tally(n.merged, n.total)}{GAP}{n.running} {TEXT.running}</Text>
      {n.stuck > 0 && <Text color={TONE.attention}>{n.stuck} {TEXT.stuck}</Text>}
      {v.source === 'fixture' && <Text dimColor>{TEXT.sample}</Text>}
    </Box>
  )
}

// Cells the header counts take, from the same words headerCounts draws, so the title can be cut at a word to the room left.
function headerCountsWidth(v: FloorView): number {
  if (v.finishedAt !== null) return [...TEXT.finished(v.finishedAt.slice(0, 10))].length
  const n = countsOf(v)
  const parts = [`${TEXT.crews.tally(n.merged, n.total)}${GAP}${n.running} ${TEXT.running}`,
    ...(n.stuck > 0 ? [`${n.stuck} ${TEXT.stuck}`] : []), ...(v.source === 'fixture' ? [TEXT.sample] : [])]
  return [...parts.join(GAP)].length
}

// The short title and the counts on one line, then a line of its own when the pane is not focused; with no run, the message and how to
// start one; before the first read, only that it is reading.
function header(el: El, d: PaneData) {
  const { Box, Text } = el
  const v = d.view
  const hint = d.isFocused ? null : <Text color={TONE.attention} wrap="wrap">{TEXT.focusHint}</Text>
  if (v.source === 'none') {
    return (
      <Box flexDirection="column">
        {v.error !== null
          ? <Text bold color={TONE.fail} wrap="wrap">{v.error}</Text>
          : <Text bold wrap="wrap">{TEXT.noRun}</Text>}
        <Text dimColor wrap="wrap">{v.error !== null ? TEXT.openAgain : TEXT.noRunHint}</Text>
        {hint}
      </Box>
    )
  }
  const withCounts = d.columns >= WIDTH.HEADER_COUNTS_MIN
  // a followed run is not the one the person started: its goal gets the whole line, and the counts go below it
  const stacked = v.own != null
  const room = Math.max(WIDTH.HEADER_MIN_TITLE, d.columns - (withCounts && !stacked ? headerCountsWidth(v) + [...GAP].length : 0))
  const title = cutAtWord(v.goal ?? TEXT.band.noGoal, Math.min(room, WIDTH.TITLE_MAX))
  return (
    <Box flexDirection="column">
      <Box flexDirection={stacked ? 'column' : 'row'} columnGap={2}>
        <Box flexShrink={1} minWidth={WIDTH.HEADER_MIN_TITLE}><Text bold wrap="truncate-end">{title}</Text></Box>
        {(stacked || d.columns >= WIDTH.HEADER_COUNTS_MIN) && <Box flexShrink={0}>{headerCounts(el, v)}</Box>}
      </Box>
      {v.own != null &&<Text dimColor wrap="wrap">{TEXT.yourRunFinished(v.own.finishedAt.slice(0, 10))}</Text>}
      {hint}
    </Box>
  )
}

// The tab row of a drill-down: the key back to the dashboard, then every tab a plain Button that draws its key; the active one bold and underlined, holding the focus
// unless a preview's Cancel does. It wraps rather than cuts at a narrow width.
export function tabRow(el: El, d: PaneData, k: PaneCalls, home = true) {
  const { Box, Text, Button } = el
  const needs = countsOf(d.view).needs
  return (
    <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
      {home && (
        <Box key="tabboxdashboard">
          <Button key="tabdashboard" plain hotkey={HOTKEY.dashboard.home} onPress={() => k.onTab('dashboard')}><Text dimColor>{TEXT.tabs.dashboard}</Text></Button>
        </Box>
      )}
      {TABS.map(t => {
        const active = t.id === d.tab
        const label = t.id === 'move' && needs > 0 ? TEXT.tabs.withCount(t.label, needs) : t.label
        // autoFocus acts only when a Button mounts: the keyed Box makes the newly active tab mount again, so the focus follows the tab
        return (
          <Box key={`tabbox${t.id}${active ? 'on' : 'off'}`}>
            <Button key={`tab${t.id}`} plain hotkey={t.hotkey} {...(active && d.preview === null ? { autoFocus: true as const } : {})} onPress={() => k.onTab(t.id)}>
              {active ? <Text bold underline>{label}</Text> : <Text dimColor>{label}</Text>}
            </Button>
          </Box>
        )
      })}
    </Box>
  )
}

export function pane(el: El, d: PaneData, k: PaneCalls) {
  const { Box, Text } = el
  const v = d.view
  if (d.tab === 'dashboard') return dashboard(el, d, k)
  // nothing has read a run yet: say so, and draw nothing else
  if (v.source === 'none' && v.error === null && v.loadedAt === 0) return <Text dimColor>{TEXT.reading}</Text>
  // a run whose plan is not approved shows its setup: where the crews would be when it has none, above the planned crews on the
  // Crews tab when it has them
  const pre = setupOf(v)
  const body = v.source === 'none' ? <Text dimColor>{TEXT.noRunOpen}</Text>
    : pre !== null && v.crews.length === 0 && (d.tab === 'garden' || d.tab === 'crews') ? setup(el, d, pre)
    : pre !== null && d.tab === 'crews' ? <Box flexDirection="column">{setup(el, d, pre, true)}{crews(el, d, k)}</Box>
    : d.tab === 'garden' ? garden(el, d, k) : d.tab === 'crews' ? crews(el, d, k) : d.tab === 'move' ? move(el, d, k)
    : d.tab === 'decisions' ? decisions(el, d) : d.tab === 'adrs' ? adrs(el, d) : design(el, d, k)
  return (
    <Box flexDirection="column">
      {header(el, d)}
      {tabRow(el, d, k)}
      {body}
    </Box>
  )
}

// The desktop widget: a glance, no tabs.
export function glance(el: El, v: FloorView) {
  const { Box, Text } = el
  const n = countsOf(v)
  return (
    <Box flexDirection="column">
      <Text bold>{TEXT.crews.tally(n.merged, n.total)}</Text>
      <Text>{timeline(v.crews)}</Text>
      {n.needs > 0 && <Text color={TONE.attention}>{n.needs} {TEXT.needYou}</Text>}
    </Box>
  )
}
