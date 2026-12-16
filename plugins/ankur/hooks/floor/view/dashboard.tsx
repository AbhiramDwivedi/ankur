// The dashboard: the pane's first view. A framed header, five numbered sections and a footer, drawn in one fluid layout.
// Every section head names the key that opens its drill-down tab. Which items show depends on the pane's body rows alone (the rows
// are shared between the sections), never on its width, so every width shows the same content and only the layout reflows.
import type { El, PaneCalls, PaneData } from '../view.tsx'
import type { CostSummary, CrewView, FloorView } from '../types.ts'
import { GAP, agentMembers, countsOf, crewCounts, glyph, noCountsWord, stagesOf, tabRow, verdictText } from '../view.tsx'
import { GLYPH, HOTKEY, ROWS, SECTION_ORDER, SHARE_ORDER, STALE_COST_MS, STATUS_TONE, TONE, UNATTRIBUTED_CREW, WIDTH } from '../style.ts'
import { TEXT, cutAtWord, modelFamily } from '../text.ts'
import { cells, packParts, wrapText } from '../wrap.ts'
import { setupElapsed, setupLines, setupOf, setupStage } from '../setup.ts'
import type { Part } from '../wrap.ts'

type Key = (typeof SHARE_ORDER)[number]
// One section's body: the rows it needs to show every item (`want`), the rows it needs to show its first items and say how many
// are left (`min`), how many of its items fit the rows it is given (`count`), and its drawing of that many.
interface Sec { want: number; min: number; least?: number; count: (share: number) => number; draw: (shown: number) => unknown }

const pad = (s: string, w: number): string => ' '.repeat(Math.max(0, w - cells(s))) + s
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n))
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)
const longest = (xs: string[]): number => Math.max(0, ...xs.map(cells))
const two = (n: number): string => String(n).padStart(2, '0')

const grouped = (n: number): string => n.toLocaleString('en-US')
const dollars = (n: number): string => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const amount = (usd: number | null): string => (usd === null ? TEXT.dashboard.notPriced : dollars(usd))
const tokensOf = (n: number): string => `${grouped(n)} ${TEXT.dashboard.tok}`
const pricedSum = (xs: { usd: number | null }[]): number => Math.round(sum(xs.map(x => x.usd ?? 0)) * 100) / 100

// The run's total: its dollars, with the part that is not priced named beside them, never a zero.
function totalText(c: CostSummary): string {
  if (c.run.tokens === 0) return TEXT.dashboard.noUsage
  if (c.run.usd !== null) return dollars(c.run.usd)
  const priced = pricedSum(c.crews)
  return priced > 0 ? TEXT.dashboard.plusNotPriced(dollars(priced)) : TEXT.dashboard.notPriced
}

const clock = (iso: string): string => { const t = new Date(iso); return `${two(t.getHours())}:${two(t.getMinutes())}` }

// Whole minutes since the plan was approved, as of the read that built the view: it never ticks between reads. Before the plan has crews,
// the minutes since the run started.
function elapsedText(v: FloorView): string | null {
  const pre = setupOf(v)
  if (pre !== null) return setupElapsed(pre, v.loadedAt)
  if (v.approvedAt === null) return null
  const ms = v.loadedAt - Date.parse(v.approvedAt)
  if (!(ms >= 0)) return null
  const min = Math.floor(ms / 60_000)
  return TEXT.dashboard.elapsed(Math.floor(min / 60), min % 60)
}

// The stage the run is in: the first stage not all merged, with the count of stages.
function stageText(v: FloorView): string | null {
  const pre = setupOf(v)
  if (pre !== null) return TEXT.setup.head(setupStage(pre), null)
  const stages = stagesOf(v.crews)
  const cur = stages.find(s => s.glyph !== GLYPH.merged)
  return cur === undefined || cur.stage === null ? null : TEXT.dashboard.stage(cur.stage, stages.length)
}

const isStale = (v: FloorView): boolean => {
  if (v.cost === null || v.newestEventAt === null) return false
  return Date.parse(v.newestEventAt) - Date.parse(v.cost.at) > STALE_COST_MS
}

// ---- layout helpers ----------------------------------------------------------------------------------------------------------------

// `n` cells of room per part, the parts spread by their share of `total`: a part with items keeps at least one cell.
function spread(counts: number[], width: number): number[] {
  const total = sum(counts)
  if (total === 0) return counts.map(() => 0)
  const raw = counts.map(c => (c / total) * width)
  const out = raw.map(Math.floor)
  let left = width - sum(out)
  for (const i of raw.map((r, j) => j).sort((a, b) => raw[b]! - Math.floor(raw[b]!) - (raw[a]! - Math.floor(raw[a]!)))) {
    if (left <= 0) break
    out[i]!++
    left--
  }
  counts.forEach((c, i) => {
    if (c > 0 && out[i] === 0) {
      const big = out.indexOf(Math.max(...out))
      if (out[big]! > 1) { out[big]!--; out[i]!++ }
    }
  })
  return out
}

// A cell of a line: fixed width, so the columns of every line of a section start in the same place.
const cell = (el: El, key: string, width: number, child: unknown) => {
  const { Box } = el
  return <Box key={key} width={width} flexShrink={0}>{child}</Box>
}

// A bar of parts side by side in one Box: a run of one glyph each, in its tone.
function barOf(el: El, key: string, parts: [number, string, string | undefined][], width: number) {
  const { Box, Text } = el
  return (
    <Box key={key} width={width} flexShrink={0}>
      {parts.filter(([n]) => n > 0).map(([n, g, tone], i) => <Text key={`p${i}`} color={tone}>{g.repeat(n)}</Text>)}
    </Box>
  )
}

// Which of a list of items fit `share` rows, each item taking the rows in `costs`, with the `more` lines the rest need.
function fit(costs: number[], share: number, more: number): { shown: number; more: number } {
  if (sum(costs) <= share) return { shown: costs.length, more: 0 }
  let used = 0
  let shown = 0
  for (const c of costs) {
    if (used + c > share - more) break
    used += c
    shown++
  }
  return { shown, more: costs.length - shown }
}

// Every line a section draws is one row: its text was wrapped to the width it is drawn in (wrap.ts), so the rows the budget charges are the rows drawn.
const textLine = (el: El, key: string, text: unknown, props: Record<string, unknown> = {}) => {
  const { Text } = el
  return <Text key={key} {...props}>{text}</Text>
}

// A text that must stay one piece (a path, the hint): one Text that wraps, in a Box as high as the lines wrapText gives it, so the rows it takes
// are the rows it is charged. `rows` is 0 for no text.
function wholeText(el: El, key: string, text: string | null, width: number, props: Record<string, unknown> = {}): { rows: number; nodes: unknown[] } {
  const { Box, Text } = el
  if (text === null) return { rows: 0, nodes: [] }
  const rows = wrapText(text, width).length
  return { rows, nodes: [<Box key={key} width={width} height={rows}><Text wrap="wrap" {...props}>{text}</Text></Box>] }
}

// One item of a list: a row of cells per line it takes, a cell holding the line of its column that falls on that row.
interface Col { width: number; lines: unknown[] }
function stack(el: El, key: string, cols: Col[]): unknown[] {
  const { Box } = el
  const n = Math.max(1, ...cols.map(c => c.lines.length))
  return Array.from({ length: n }, (_, r) => (
    <Box key={`${key}${r}`} flexDirection="row">{cols.map((c, i) => cell(el, `c${i}`, c.width, c.lines[r] ?? ''))}</Box>
  ))
}

// The lines of a plain text wrapped to `width`, each drawn as one row.
const textLines = (el: El, key: string, text: string, width: number, props: Record<string, unknown> = {}, fn: (line: string) => unknown = l => l): unknown[] =>
  wrapText(text, width).map((l, i) => textLine(el, `${key}${i}`, fn(l), props))

// The "+N more" line of a list of `total` items: its lines for `n` left out, and the rows it takes at most.
function moreOf(el: El, total: number, what: string, key: string, tab: string, width: number) {
  const lines = (n: number) => textLines(el, 'more', TEXT.dashboard.more(n, what, key, tab), width)
  return { rows: lines(total).length, lines }
}

// A list section: its items, each a few rows; the rows it needs, the least it needs to show its first item and say how many are left, and its
// drawing for the rows it is given. `head` is drawn above the first item shown and charged with it.
function listSec(el: El, items: unknown[][], more: ReturnType<typeof moreOf>, head: unknown[] = []): Sec {
  const { Box } = el
  const costs = items.map((i, n) => i.length + (n === 0 ? head.length : 0))
  const want = sum(costs)
  return {
    want, min: Math.min(want, costs[0]! + more.rows), least: Math.min(want, (costs[0]! > ROWS.ITEM_LEAST ? 0 : costs[0]!) + more.rows),
    count: share => fit(costs, share, more.rows).shown,
    draw: shown => (
      <Box flexDirection="column">{shown > 0 && head}{items.slice(0, shown).flat()}{shown < items.length && more.lines(items.length - shown)}</Box>
    ),
  }
}

// ---- header -----------------------------------------------------------------------------------------------------------------------

// A piece of a header line, drawn as one Text: its dim words beside it.
function partText(el: El, p: Part, key: string) {
  const { Text } = el
  return (
    <Text key={key} {...(p.color === undefined ? {} : { color: p.color })} {...(p.bold === true ? { bold: true as const } : {})}>
      {p.lead !== undefined && <Text dimColor>{p.lead}</Text>}{p.text}{p.tail !== undefined && <Text dimColor>{p.tail}</Text>}
    </Text>
  )
}

// The parts side by side in `room` cells: a row of them per line they take.
function partRows(el: El, key: string, parts: Part[], room: number): unknown[] {
  const { Box } = el
  return packParts(parts, room, WIDTH.GAP).map((line, i) => (
    <Box key={`${key}${i}`} flexDirection="row" columnGap={WIDTH.GAP}>{line.map((p, j) => partText(el, p, `p${j}`))}</Box>
  ))
}

// The frame: the goal, the stage, the time and cost, the counts, and the tag when something waits on the client. It is made of its rows, so the
// rows it takes are the rows it draws.
interface Framed { node: unknown; rows: number }
function header(el: El, d: PaneData): Framed {
  const { Box, Text } = el
  const v = d.view
  const inner = d.columns - 2 * (WIDTH.FRAME_PAD + WIDTH.FRAME_BORDER)
  const frame = (children: unknown[]): Framed => ({
    rows: children.length + 2 * WIDTH.FRAME_BORDER,
    node: <Box flexDirection="column" borderStyle="round" borderColor={TONE.border} paddingX={WIDTH.FRAME_PAD}>{children}</Box>,
  })
  if (v.source === 'none') {
    if (v.error === null && v.loadedAt === 0) return frame(textLines(el, 'r', TEXT.reading, inner, { dimColor: true }))
    return frame([
      ...(v.error !== null ? textLines(el, 'e', v.error, inner, { color: TONE.fail }) : textLines(el, 'e', TEXT.noRun, inner, { bold: true })),
      ...textLines(el, 'h', v.error !== null ? TEXT.openAgain : TEXT.noRunHint, inner),
    ])
  }
  const n = countsOf(v)
  const goal = v.goal ?? TEXT.band.noGoal
  const live = v.own != null
  const mark = TEXT.band.live
  const room = live ? inner - cells(mark) - WIDTH.GAP : inner
  // the title takes at most two lines at the full width: the counts sit on their own line, so they take none of its room
  const wrapped = wrapText(goal, room)
  // a title that wraps over more lines than it may keeps the lines it may and ends its last at a word
  const title = wrapped.length > ROWS.TITLE_LINES
    ? [...wrapped.slice(0, ROWS.TITLE_LINES - 1), cutAtWord(wrapped.slice(ROWS.TITLE_LINES - 1).join(' '), room)] : wrapped
  const stats: Part[] = [
    ...(v.finishedAt === null && stageText(v) !== null ? [{ text: stageText(v)! }] : []),
    ...(v.finishedAt === null && elapsedText(v) !== null ? [{ text: elapsedText(v)! }] : []),
    ...(v.cost === null ? [] : [
      { text: totalText(v.cost), tail: ` ${TEXT.dashboard.asOf(clock(v.cost.at))}` },
      ...(isStale(v) ? [{ text: TEXT.dashboard.older, color: TONE.attention }] : []),
    ]),
  ]
  const counts: Part[] = [
    ...(v.finishedAt !== null ? [{ text: `${GLYPH.merged} ${TEXT.finished(v.finishedAt.slice(0, 10))}`, color: TONE.done }]
      : [{ text: `${TEXT.crews.tally(n.merged, n.total)}${GAP}${n.running} ${TEXT.running}` },
        ...(n.stuck > 0 ? [{ text: `${GLYPH.stuck} ${n.stuck} ${TEXT.stuck}`, color: TONE.attention }] : [])]),
    ...(v.source === 'fixture' ? [{ text: '', lead: TEXT.sample }] : []),
    ...(n.needs > 0 ? [{ text: `${GLYPH.need} ${TEXT.dashboard.waiting}`, color: TONE.attention, bold: true }] : []),
  ]
  return frame([
    ...title.map((l, i) => live
      ? (
        <Box key={`title${i}`} flexDirection="row" columnGap={WIDTH.GAP}>
          {i === 0 ? <Text bold>{mark}</Text> : cell(el, 'm', cells(mark), '')}
          <Text bold>{l}</Text>
        </Box>
      )
      : textLine(el, `title${i}`, l, { bold: true })),
    ...(v.own != null ? textLines(el, 'own', TEXT.yourRunFinished(v.own.finishedAt.slice(0, 10)), inner, { dimColor: true }) : []),
    ...(stats.length > 0 ? partRows(el, 'stats', stats, inner) : []),
    ...partRows(el, 'counts', counts, inner),
  ])
}

// A later read that failed: the lines under the frame, in the warning tone, naming the read and the time of the last good one.
const lateLines = (el: El, d: PaneData): unknown[] =>
  d.late == null ? [] : textLines(el, 'late', TEXT.dashboard.readLate(d.late.message, clock(new Date(d.late.goodAt).toISOString())), d.columns, { color: TONE.attention })

// ---- section head and footer ---------------------------------------------------------------------------------------------------------

// The keys of the buttons that stand where a tab's own key stands, so a press by that key reaches the same view from the dashboard.
const BUTTON_KEY: Record<string, string> = { [HOTKEY.dashboard.sections.crews]: 'tabcrews', [HOTKEY.dashboard.sections.move]: 'tabmove', [HOTKEY.dashboard.sections.decisions]: 'tabdecisions' }

// `NN // NAME`, a rule across the rest of the width, and the Button whose key is the section's digit. The short form puts a word or two
// (`summary`, with its width in cells) between the name and the rule.
function sectionHead(el: El, n: number, name: string, key: string, tab: string, width: number, focus: boolean, onPress: () => void, summary?: { node: unknown; cells: number }) {
  const { Box, Text, Button } = el
  const title = `${TEXT.dashboard.head(n)}${name}`
  const rule = Math.max(0, width - cells(title) - (summary === undefined ? 0 : WIDTH.GAP + summary.cells) - (WIDTH.KEY_PREFIX + cells(tab)) - 2)
  return (
    <Box key={`head${key}`} flexDirection="row">
      <Text><Text color={TONE.border}>{TEXT.dashboard.head(n)}</Text><Text bold>{name}</Text></Text>
      {summary !== undefined && <Text>{GAP}{summary.node}</Text>}
      <Text color={TONE.border}> {GLYPH.rule.repeat(rule)} </Text>
      <Button key={BUTTON_KEY[key] ?? `sec${key}`} plain hotkey={key} label={TEXT.dashboard.open(tab)} {...(focus ? { autoFocus: true as const } : {})} onPress={onPress}>{tab}</Button>
    </Box>
  )
}

// The run dir, wrapped rather than cut.
const dirOf = (el: El, d: PaneData) => wholeText(el, 'dir', d.view.dir, d.columns)

// The run dir, then the keys of the two tabs that have no section. The short form draws the keys alone on
// one line, after `lead` when the pane has no row for a header line.
function footer(el: El, d: PaneData, k: PaneCalls, short = false, lead: unknown = null, gap = 1) {
  const { Box, Text, Button } = el
  return (
    <Box key="footer" flexDirection="column" {...(short ? {} : { marginTop: gap })}>
      {!short && dirOf(el, d).nodes}
      <Box flexDirection="row" flexWrap="wrap" columnGap={WIDTH.GAP}>
        {lead}
        <Button key="tabgarden" plain hotkey={HOTKEY.tabs.garden} onPress={() => k.onTab('garden')}>{TEXT.tabs.garden}</Button>
        <Button key="tabadrs" plain hotkey={HOTKEY.tabs.adrs} onPress={() => k.onTab('adrs')}>{TEXT.tabs.adrs}</Button>
        <Button key="tabdesign" plain hotkey={HOTKEY.tabs.design} onPress={() => k.onTab('design')}>{TEXT.tabs.design}</Button>
      </Box>
    </Box>
  )
}

// ---- 01 stages --------------------------------------------------------------------------------------------------------------------

const toneOfGlyph = (g: string) =>
  g === GLYPH.stuck ? TONE.attention : g === GLYPH.merged ? TONE.done : g === GLYPH.running ? undefined : TONE.quiet

function stagesSec(el: El, v: FloorView, width: number): Sec {
  const { Box, Text } = el
  // the way 02 orders crews: the stuck or running stage first, so the first line shown is the stage the run is in
  const rank = (g: string) => [GLYPH.stuck, GLYPH.running, GLYPH.planned].indexOf(g) === -1 ? 3 : [GLYPH.stuck, GLYPH.running, GLYPH.planned].indexOf(g)
  const stages = stagesOf(v.crews).sort((a, b) => rank(a.glyph) - rank(b.glyph))
  if (stages.length === 0) {
    const pre = setupOf(v)
    return lineSec(el, pre === null ? TEXT.crews.none : TEXT.setup.head(setupStage(pre), setupElapsed(pre, v.loadedAt)), width)
  }
  const merged = ` ${TEXT.merged}`
  const rows = stages.map(s => ({
    glyph: s.glyph, name: s.stage === null ? 'S?' : `S${s.stage}`, total: s.crews.length,
    done: s.crews.filter(c => c.status === 'merged' || c.status === 'dropped').length, run: s.crews.filter(c => c.status === 'running').length,
  }))
  const nameW = longest(rows.map(r => r.name))
  const numW = longest(rows.map(r => `${r.done}/${r.total}`)) + cells(merged)
  const barW = clamp(width - WIDTH.GLYPH_COL - nameW - 2 * WIDTH.GAP - numW, WIDTH.BAR_MIN, WIDTH.BAR_MAX)
  const line = (r: (typeof rows)[number]) => {
    const [a, b, c] = spread([r.done, r.run, r.total - r.done - r.run], barW) as [number, number, number]
    return (
      <Box key={`stage${r.name}`} flexDirection="row">
        {cell(el, 'g', WIDTH.GLYPH_COL, <Text color={toneOfGlyph(r.glyph)}>{r.glyph}</Text>)}
        {cell(el, 'n', nameW + WIDTH.GAP, <Text>{r.name}</Text>)}
        {barOf(el, 'bar', [[a, GLYPH.barDone, TONE.done], [b, GLYPH.barRun, undefined], [c, GLYPH.barTodo, TONE.border]], barW + WIDTH.GAP)}
        {cell(el, 'c', numW, <Text>{pad(`${r.done}/${r.total}`, numW - cells(merged))}<Text dimColor>{merged}</Text></Text>)}
      </Box>
    )
  }
  return listSec(el, rows.map(r => [line(r)]), moreOf(el, rows.length, '', HOTKEY.dashboard.sections.stages, TEXT.tabs.crews, width))
}

// A section that is one sentence.
function lineSec(el: El, text: string, width: number): Sec {
  const { Box } = el
  const lines = textLines(el, 'line', text, width)
  return { want: lines.length, min: lines.length, count: () => 0, draw: () => <Box flexDirection="column">{lines}</Box> }
}

// ---- 02 crews ---------------------------------------------------------------------------------------------------------------------

// Stuck first, then running, planned and finished; the plan's order inside each.
const rank = (c: CrewView): number => (c.stuck ? 0 : c.status === 'running' ? 1 : c.status === 'merged' || c.status === 'dropped' ? 3 : 2)
const hasProgress = (c: CrewView): boolean => c.status === 'running' && agentMembers(c).length > 0
const stateWord = (c: CrewView): string => (c.stuck ? TEXT.stuck : (c.status ?? TEXT.crews.noStatus))
const toneOf = (c: CrewView) => (c.stuck ? TONE.attention : STATUS_TONE[c.status ?? 'planned'])
const nowOf = (c: CrewView): string => (c.stuck ? c.stuck.detail : (c.latest ?? ''))
const countOr = (n: number): string => (n > 0 ? String(n) : TEXT.crews.noStatus)

function countParts(c: CrewView): string[] {
  const n = crewCounts(c)
  return [
    n.agents > 0 ? TEXT.crews.agents(n.agents) : '', n.qc > 0 ? TEXT.crews.qcRounds(n.qc) : '', n.checks > 0 ? TEXT.crews.checkRuns(n.checks) : '',
  ].filter(p => p !== '')
}

// Lines drawn one row each, under the glyph column.
const indented = (el: El, key: string, lines: unknown[]): unknown[] => {
  const { Box } = el
  return lines.map((l, i) => <Box key={`${key}${i}`} paddingLeft={WIDTH.GLYPH_COL}>{l}</Box>)
}

// Spawned, working and reported members of a running crew, side by side in `width` cells.
function progressLines(el: El, c: CrewView, width: number): unknown[] {
  const { Text } = el
  const p = TEXT.dashboard.progress
  const members = agentMembers(c)
  const reported = members.filter(m => m.state === 'reported').length
  const working = members.filter(m => m.state !== 'reported' && m.state !== 'allowance-spent').length
  const parts: Part[] = [
    { lead: `${p.spawned} `, text: String(members.length) }, { lead: `${p.working} `, text: String(working) }, { lead: `${p.reported} `, text: String(reported) },
  ]
  return indented(el, `prog${c.slug}`, packParts(parts, width - WIDTH.GLYPH_COL, WIDTH.GAP).map((line, i) => (
    <Text key={`pl${i}`}>
      {line.map((x, j) => <Text key={`x${j}`}>{j > 0 ? GAP : ''}<Text dimColor>{x.lead}</Text>{x.text}</Text>)}
    </Text>
  )))
}

function crewsSec(el: El, v: FloorView, width: number): Sec {
  const { Box, Text } = el
  if (v.crews.length === 0) {
    // before the crews: the questions waiting on the client and each agent the main session runs, one item each
    const pre = setupOf(v)
    if (pre === null) return lineSec(el, TEXT.crews.none, width)
    const toneProps = (t: 'attention' | 'dim' | null): Record<string, unknown> => (t === 'attention' ? { color: TONE.attention, bold: true } : t === 'dim' ? { dimColor: true } : {})
    const items = setupLines(pre, v.loadedAt).filter(l => l.key !== 'head').map(l => textLines(el, `setup${l.key}`, l.text, width, toneProps(l.tone)))
    return listSec(el, items, moreOf(el, items.length, '', HOTKEY.dashboard.sections.crews, TEXT.tabs.crews, width))
  }
  const crews = [...v.crews].sort((a, b) => rank(a) - rank(b))
  const spend = new Map((v.cost?.crews ?? []).map(c => [c.crew, c]))
  const costOf = (c: CrewView): string => (spend.has(c.slug) ? amount(spend.get(c.slug)!.usd) : TEXT.crews.noStatus)
  const slugW = longest(crews.map(c => c.slug))
  const costW = longest([TEXT.dashboard.cols.cost, ...crews.map(costOf)])
  const colW = {
    agents: longest([TEXT.dashboard.cols.agents]), qc: Math.max(WIDTH.COUNT_COL_MIN, cells(TEXT.dashboard.cols.qc)), checks: longest([TEXT.dashboard.cols.checks]),
  }
  // the table when its columns leave the "now" column room, else a block per crew
  const stateW = WIDTH.GLYPH_COL + WIDTH.STATE_COL
  const fixed = [slugW, stateW, colW.agents, colW.qc, colW.checks, costW].reduce((a, w) => a + w + WIDTH.GAP, 0)
  const nowW = width - fixed
  const table = nowW >= WIDTH.NOW_MIN
  const one = (text: string) => [<Text key="t">{text}</Text>]
  const nowText = (c: CrewView, w: number, label = '') => {
    const lines = wrapText(`${label}${nowOf(c)}`, w)
    const tone = c.stuck ? TONE.attention : undefined
    return lines.map((l, i) => (
      <Text key={`n${i}`} {...(tone === undefined ? {} : { color: tone })}>
        {i === 0 && label !== '' ? <Text dimColor>{label}</Text> : null}{verdictText(el, i === 0 && label !== '' ? l.slice(label.length) : l)}
      </Text>
    ))
  }

  const tableRow = (c: CrewView) => {
    const n = crewCounts(c)
    const tone = toneOf(c)
    return [
      ...stack(el, `crew${c.slug}`, [
        { width: slugW + WIDTH.GAP, lines: wrapText(c.slug, slugW).map((l, i) => <Text key={`s${i}`}>{l}</Text>) },
        { width: stateW + WIDTH.GAP, lines: [<Text key="st" color={tone}>{glyph(c)} {stateWord(c)}</Text>] },
        { width: colW.agents + WIDTH.GAP, lines: one(pad(countOr(n.agents), colW.agents)) },
        { width: colW.qc + WIDTH.GAP, lines: one(pad(countOr(n.qc), colW.qc)) },
        { width: colW.checks + WIDTH.GAP, lines: one(pad(countOr(n.checks), colW.checks)) },
        { width: costW + WIDTH.GAP, lines: one(pad(costOf(c), costW)) },
        { width: nowW, lines: nowText(c, nowW) },
      ]),
      ...(hasProgress(c) ? progressLines(el, c, width) : []),
    ]
  }
  const blockRow = (c: CrewView) => {
    const tone = toneOf(c)
    const parts = countParts(c)
    const slugCell = width - WIDTH.GLYPH_COL - (WIDTH.STATE_COL + WIDTH.GAP) - costW
    return [
      ...stack(el, `crew${c.slug}`, [
        { width: WIDTH.GLYPH_COL, lines: [<Text key="g" color={tone}>{glyph(c)}</Text>] },
        { width: slugCell, lines: wrapText(c.slug, slugCell - WIDTH.GAP).map((l, i) => <Text key={`s${i}`}>{l}</Text>) },
        { width: WIDTH.STATE_COL + WIDTH.GAP, lines: [<Text key="st" color={tone}>{stateWord(c)}</Text>] },
        { width: costW, lines: one(pad(costOf(c), costW)) },
      ]),
      ...(parts.length === 0 && noCountsWord(c) === null ? [] : indented(el, `cnt${c.slug}`, textLines(el, 'c', (parts.length > 0 ? parts : [noCountsWord(c)!]).join(GAP), width - WIDTH.GLYPH_COL))),
      ...indented(el, `now${c.slug}`, nowText(c, width - WIDTH.GLYPH_COL, `${TEXT.dashboard.now} `)),
      ...(hasProgress(c) ? progressLines(el, c, width) : []),
    ]
  }
  const cols = TEXT.dashboard.cols
  const head = stack(el, 'cols', [
    { width: slugW + WIDTH.GAP, lines: [<Text key="s" dimColor>{cols.crew}</Text>] },
    { width: stateW + WIDTH.GAP, lines: [] },
    { width: colW.agents + WIDTH.GAP, lines: [<Text key="a" dimColor>{pad(cols.agents, colW.agents)}</Text>] },
    { width: colW.qc + WIDTH.GAP, lines: [<Text key="q" dimColor>{pad(cols.qc, colW.qc)}</Text>] },
    { width: colW.checks + WIDTH.GAP, lines: [<Text key="k" dimColor>{pad(cols.checks, colW.checks)}</Text>] },
    { width: costW + WIDTH.GAP, lines: [<Text key="c" dimColor>{pad(cols.cost, costW)}</Text>] },
    { width: nowW, lines: [<Text key="n" dimColor>{cols.now}</Text>] },
  ])
  return listSec(el, crews.map(table ? tableRow : blockRow), moreOf(el, crews.length, TEXT.dashboard.crewsWord, HOTKEY.dashboard.sections.crews, TEXT.tabs.crews, width), table ? head : [])
}

// ---- 03 spend ---------------------------------------------------------------------------------------------------------------------

interface Amount { tokens: number; usd: number | null; usdText?: string }

// The costliest crew of the plan, by dollars (a crew with no price after the priced ones, by tokens): the one 03's key opens in detail.
export function costliestCrew(v: FloorView): string | null {
  const plan = new Set(v.crews.map(c => c.slug))
  const list = (v.cost?.crews ?? []).filter(c => plan.has(c.crew))
  list.sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1) || b.tokens - a.tokens)
  return list[0]?.crew ?? null
}

function spendSec(el: El, v: FloorView, width: number): Sec {
  const { Box, Text } = el
  const cost = v.cost
  if (cost === null) return lineSec(el, TEXT.dashboard.spendNone, width)
  if (cost.run.tokens === 0) return lineSec(el, TEXT.dashboard.noUsage, width)
  // one line per model family
  const byFamily = new Map<string, Amount>()
  for (const m of cost.models) {
    const cur = byFamily.get(modelFamily(m.model))
    byFamily.set(modelFamily(m.model), cur === undefined ? { tokens: m.tokens, usd: m.usd }
      : { tokens: cur.tokens + m.tokens, usd: cur.usd === null || m.usd === null ? null : cur.usd + m.usd })
  }
  const models = [...byFamily.entries()].map(([name, a]) => ({ name, ...a })).sort((a, b) => b.tokens - a.tokens)
  const crews = cost.crews.filter(c => c.crew !== UNATTRIBUTED_CREW)
    .sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1) || b.tokens - a.tokens)
  const unattributed = cost.crews.find(c => c.crew === UNATTRIBUTED_CREW)
  const total = totalText(cost)

  const labelW = longest(models.map(m => m.name))
  const tokW = longest([tokensOf(cost.run.tokens), ...cost.crews.map(c => tokensOf(c.tokens)), ...models.map(m => tokensOf(m.tokens))])
  const usdW = longest([...cost.crews.map(c => amount(c.usd)), ...models.map(m => amount(m.usd)), dollars(pricedSum(cost.crews)), total])
  const barW = clamp(width - labelW - tokW - usdW - 3 * WIDTH.GAP, WIDTH.BAR_MIN, WIDTH.BAR_MAX)
  const slugW = labelW + barW + 2 * WIDTH.GAP
  const tokenText = (n: number) => <Text key="t">{pad(grouped(n), tokW - cells(` ${TEXT.dashboard.tok}`))}<Text dimColor> {TEXT.dashboard.tok}</Text></Text>

  const modelLine = (m: (typeof models)[number]) => {
    const [a, b] = spread([m.tokens, cost.run.tokens - m.tokens], barW) as [number, number]
    return (
      <Box key={`model${m.name}`} flexDirection="row">
        {cell(el, 'l', labelW + WIDTH.GAP, <Text>{m.name}</Text>)}
        {barOf(el, 'bar', [[a, GLYPH.barDone, undefined], [b, GLYPH.barTodo, TONE.border]], barW + WIDTH.GAP)}
        {cell(el, 't', tokW + WIDTH.GAP, tokenText(m.tokens))}
        {cell(el, 'u', usdW, <Text>{pad(amount(m.usd), usdW)}</Text>)}
      </Box>
    )
  }
  // a crew's line: its name wraps in the room of the label and bar, and its numbers stand on the first row
  const crewLine = (name: string, a: Amount): unknown[] => stack(el, `spend${name}`, [
    { width: slugW, lines: wrapText(name, slugW).map((l, i) => <Text key={`n${i}`}>{l}</Text>) },
    { width: tokW + WIDTH.GAP, lines: [tokenText(a.tokens)] },
    { width: usdW, lines: [<Text key="u">{pad(a.usdText ?? amount(a.usd), usdW)}</Text>] },
  ])
  const totalLine = (
    <Box key="total" flexDirection="row">
      {cell(el, 'l', slugW, <Text>{TEXT.dashboard.total}</Text>)}
      {cell(el, 't', tokW + WIDTH.GAP, tokenText(cost.run.tokens))}
      {cell(el, 'u', usdW, <Text>{pad(total, usdW)}</Text>)}
    </Box>
  )
  // the line that counts the crews left out, so the lines shown always add up to the run total
  const rollupOf = (hidden: typeof crews): unknown[] => {
    const rollup: Amount = { tokens: sum(hidden.map(c => c.tokens)), usd: hidden.every(c => c.usd !== null) ? pricedSum(hidden) : null }
    // a left-out crew that is not priced keeps its words in the roll-up, as the total does
    if (rollup.usd === null) rollup.usdText = pricedSum(hidden) > 0 ? TEXT.dashboard.plusNotPriced(dollars(pricedSum(hidden))) : TEXT.dashboard.notPriced
    return crewLine(TEXT.dashboard.rollup(hidden.length), rollup)
  }
  const crewItems = crews.map(c => crewLine(c.crew, c))
  const costs = crewItems.map(i => i.length)
  const tail = unattributed === undefined ? [] : crewLine(unattributed.crew, unattributed)
  // every model, the unattributed line and the total are always shown, and with them the roll-up; the least keeps one named crew beside it
  const fixed = models.length + tail.length + 1
  const rollRows = rollupOf(crews).length
  const want = fixed + sum(costs)
  return {
    want, min: Math.min(want, fixed + rollRows + (costs[0] ?? 0)),
    // the most crews that fit with the roll-up of the rest, or all of them when the whole fits
    count: share => {
      if (share >= want) return crews.length
      for (let k = crews.length - 1; k > 0; k--) if (fixed + rollRows + sum(costs.slice(0, k)) <= share) return k
      return 0
    },
    draw: shown => {
      const hidden = crews.slice(shown)
      return (
        <Box flexDirection="column">
          {models.map(modelLine)}{crewItems.slice(0, shown).flat()}{tail}{hidden.length > 0 && rollupOf(hidden)}{totalLine}
        </Box>
      )
    },
  }
}

// ---- 04 your move and 05 latest decisions ------------------------------------------------------------------------------------------------

// What waits on the client: the stuck crews, then the open inbox items, newest first.
function moveSec(el: El, v: FloorView, width: number): Sec {
  const { Text } = el
  const items = [
    ...v.crews.filter(c => c.stuck).map(c => ({ key: `s${c.slug}`, mark: GLYPH.stuck, text: `${c.slug}${GAP}${c.stuck!.detail}` })),
    ...[...v.needs].reverse().map(n => ({ key: `n${n.id}`, mark: GLYPH.need, text: `${TEXT.move.kind(n.kind)}${GAP}${n.title}` })),
  ]
  if (items.length === 0) return lineSec(el, TEXT.move.empty, width)
  return listSec(el, items.map(i => stack(el, i.key, [
    { width: WIDTH.GLYPH_COL, lines: [<Text key="m" color={TONE.attention}>{i.mark}</Text>] },
    { width: width - WIDTH.GLYPH_COL, lines: textLines(el, 't', i.text, width - WIDTH.GLYPH_COL) },
  ])), moreOf(el, items.length, '', HOTKEY.dashboard.sections.move, TEXT.tabs.move, width))
}

function decisionsSec(el: El, v: FloorView, width: number): Sec {
  const { Text } = el
  const items = [...v.decisions].reverse()
  if (items.length === 0) return lineSec(el, TEXT.decisions.empty, width)
  const dateW = Math.min(WIDTH.DATE_COL_DASH, Math.floor(width / 2))
  return listSec(el, items.map((x, i) => stack(el, `d${i}`, [
    { width: dateW, lines: [<Text key="d">{x.time}</Text>] },
    { width: width - dateW, lines: textLines(el, 't', x.text, width - dateW, {}, l => verdictText(el, l)) },
  ])), moreOf(el, items.length, '', HOTKEY.dashboard.sections.decisions, TEXT.tabs.decisions, width))
}

// ---- the rows ---------------------------------------------------------------------------------------------------------------------

// The least a section needs: a list that cannot show its first item whole still shows its "+N more" line, so one long item hides no section.
const least = (s: Sec): number => s.least ?? s.min

// The rows each section may draw: the one row every section draws (reserved with its head), then first the least each needs to say
// what it holds, then what is left in the order of SHARE_ORDER. `rows` is the pane's body rows; a pane that gives none shows everything.
function shares(secs: Record<Key, Sec>, rows: number | undefined, reserved: number): Record<Key, number> {
  if (rows === undefined) return Object.fromEntries(SHARE_ORDER.map(k => [k, secs[k].want])) as Record<Key, number>
  let left = Math.max(0, rows - reserved)
  const out = { crews: 1, move: 1, spend: 1, stages: 1, decisions: 1 } as Record<Key, number>
  for (const k of SHARE_ORDER) { const g = Math.min(Math.max(0, least(secs[k]) - 1), left); out[k] += g; left -= g }
  for (const k of SHARE_ORDER) { const g = Math.min(Math.max(0, secs[k].min - out[k]), left); out[k] += g; left -= g }
  for (const k of SHARE_ORDER) { const g = Math.min(secs[k].want - out[k], left); out[k] += g; left -= g }
  return out
}

// The rows the full form needs: what it reserves, and the least each section needs to show its first items and say how many are left.
const leastRows = (secs: Record<Key, Sec>, reserved: number): number => reserved + sum(SHARE_ORDER.map(k => Math.max(0, least(secs[k]) - 1)))

// ---- the short form ---------------------------------------------------------------------------------------------------------------

// The cells the two footer Buttons take with the gap between them.
const keysWidth = (): number =>
  2 * WIDTH.KEY_PREFIX + cells(TEXT.tabs.adrs) + cells(TEXT.tabs.design) + WIDTH.GAP

// The goal in one line, after the live run's mark when the floor follows one, and then (dim) the date the session's own run finished: the goal is
// cut at a word to the room it is given, and the date stays only while the goal keeps WIDTH.TITLE_KEEP cells or all of itself.
function shortTitle(el: El, v: FloorView, room: number) {
  const { Box, Text } = el
  const mark = v.own != null ? TEXT.band.live : null
  const own = v.own != null ? TEXT.yourRunFinished(v.own.finishedAt.slice(0, 10)) : null
  const goal = v.goal ?? TEXT.band.noGoal
  const avail = room - (mark === null ? 0 : cells(mark) + WIDTH.GAP) - WIDTH.GAP
  const ownRoom = own === null ? 0 : cells(own) + WIDTH.GAP
  const withOwn = own !== null && (cells(goal) + ownRoom <= avail || avail - ownRoom >= WIDTH.TITLE_KEEP)
  const title = cutAtWord(goal, Math.max(WIDTH.HEADER_MIN_TITLE, avail - (withOwn ? ownRoom : 0)))
  return (
    <Box key="title" flexDirection="row" columnGap={WIDTH.GAP}>
      {mark !== null && <Text bold>{mark}</Text>}
      <Text bold>{title}</Text>
      {withOwn && <Text dimColor>{own}</Text>}
    </Box>
  )
}

// A word or two beside each section's head: the stage, the crews' counts with the stuck crew named, the spend with the time it is as of, what
// waits on the client and how many decisions. Each takes the fullest wording that fits the room its head leaves it (`room`, in cells).
// The crews section's summary before the crews: the questions waiting on the client, then how many agents work.
function setupCrewsSummary(v: FloorView): { text: string; color?: string; bold?: boolean }[][] {
  const pre = setupOf(v)
  if (pre === null) return []
  const ask = pre.asking === null ? [] : [{ text: TEXT.setup.askingShort(pre.asking.questions), color: TONE.attention, bold: true }]
  const work = pre.agents.length === 0 ? [] : [{ text: TEXT.setup.agents(pre.agents.length) }]
  return [[...ask, ...work], ask.length > 0 ? ask : work]
}

function summaries(el: El, v: FloorView, room: Record<Key, number>, withFrame: boolean, late: PaneData['late']): Partial<Record<Key, { node: unknown; cells: number }>> {
  const { Text } = el
  const n = countsOf(v)
  const s = TEXT.dashboard.short
  type Part = { text: string; color?: string; bold?: boolean }
  const made = (key: Key, options: Part[][]) => {
    const parts = options.find(o => cells(o.map(p => p.text).join(GAP)) <= room[key]) ?? options[options.length - 1] ?? []
    return parts.length === 0 ? undefined : {
      cells: cells(parts.map(p => p.text).join(GAP)),
      node: parts.map((p, i) => <Text key={i} {...(p.color === undefined ? {} : { color: p.color })} {...(p.bold === true ? { bold: true as const } : {})}>{i > 0 ? GAP : ''}{p.text}</Text>),
    }
  }
  const stage = stageText(v)
  const spend = v.cost === null ? s.spendNone : v.cost.run.tokens === 0 ? TEXT.dashboard.noUsage : totalText(v.cost)
  const asOf = v.cost === null || v.cost.run.tokens === 0 ? '' : ` ${TEXT.dashboard.asOf(clock(v.cost.at))}`
  const stuck = v.crews.filter(c => c.stuck)
  const running = n.running > 0 ? [{ text: `${n.running} ${TEXT.running}` }] : []
  const stuckParts = (named: boolean): Part[] => n.stuck === 0 ? [] : [{ text: `${GLYPH.stuck} ${named && stuck[0] !== undefined ? s.stuckNamed(n.stuck, stuck[0].slug) : `${n.stuck} ${TEXT.stuck}`}`, color: TONE.attention }]
  const elapsed = v.finishedAt === null ? elapsedText(v) : null
  // a stopped cost meter reads as stale beside the spend, in the warning tone, with or without the frame that says it too
  const older: Part[] = v.cost !== null && isStale(v) ? [{ text: TEXT.dashboard.older, color: TONE.attention }] : []
  return {
    stages: withFrame ? undefined : made('stages', v.finishedAt !== null ? [[{ text: `${GLYPH.merged} ${TEXT.finished(v.finishedAt.slice(0, 10))}`, color: TONE.done }]]
      : stage === null ? [] : [[{ text: stage }, ...(elapsed === null ? [] : [{ text: elapsed }])], [{ text: stage }]]),
    crews: made('crews', v.crews.length === 0 ? setupCrewsSummary(v) : n.stuck + n.running === 0 ? [[{ text: TEXT.crews.tally(n.merged, n.total) }]]
      : [[...stuckParts(true), ...running], [...stuckParts(false), ...running]]),
    spend: made('spend', late != null && !withFrame ? [[{ text: s.readLate(clock(new Date(late.goodAt).toISOString())), color: TONE.attention }]] : withFrame ? [[...older], []] : [[{ text: `${spend}${asOf}` }, ...older], [{ text: spend }, ...older], [{ text: spend }]]),
    move: withFrame && n.needs > 0 ? undefined : made('move', [[n.needs > 0 ? { text: `${GLYPH.need} ${TEXT.dashboard.waiting}`, color: TONE.attention, bold: true } : { text: s.moveEmpty }]]),
    decisions: made('decisions', [[{ text: v.decisions.length === 0 ? s.decisionsNone : s.decisions(v.decisions.length) }]]),
  }
}

export function dashboard(el: El, d: PaneData, k: PaneCalls) {
  const { Box, Text } = el
  const v = d.view
  const columns = d.columns
  const hdr = header(el, d)
  const { rows: hintRows, nodes: hint } = wholeText(el, 'hint', d.isFocused ? null : TEXT.focusHint, columns, { color: TONE.attention })
  const late = lateLines(el, d)
  if (v.source === 'none' && (v.error !== null || v.loadedAt !== 0)) return <Box flexDirection="column">{hdr.node}{hint}{tabRow(el, d, k, false)}</Box>
  const reading = v.source === 'none'
  const S = HOTKEY.dashboard.sections
  const needs = countsOf(v).needs > 0
  const side = columns >= 2 * WIDTH.SECTION_MIN + WIDTH.SECTION_GAP
  const half = Math.floor((columns - WIDTH.SECTION_GAP) / 2)
  const widths = { stages: columns, crews: columns, spend: columns, move: side ? half : columns, decisions: side ? columns - WIDTH.SECTION_GAP - half : columns }
  const build = (w: Record<Key, number>): Record<Key, Sec> => reading
    ? Object.fromEntries(SHARE_ORDER.map(key => [key, { want: 1, min: 1, count: () => 0, draw: () => <Text dimColor>{TEXT.dashboard.reading}</Text> }])) as Record<Key, Sec>
    : {
      stages: stagesSec(el, v, w.stages), crews: crewsSec(el, v, w.crews), spend: spendSec(el, v, w.spend),
      move: moveSec(el, v, w.move), decisions: decisionsSec(el, v, w.decisions),
    }
  const secs = build(widths)
  // Which items show depends on the rows alone, never on the width, so the rows are counted in the lines the sections wrap to at the
  // narrowest section width the pane gives, or its own when it is narrower: `ref`, and `rows` and the frame are charged from it. A wider pane
  // wraps to the same lines or fewer, never more; it shows no more items than `ref` does, and no more than its own lines fit.
  const refColumns = Math.min(columns, WIDTH.SECTION_MIN)
  const ref = refColumns === columns ? secs : build({ stages: refColumns, crews: refColumns, spend: refColumns, move: refColumns, decisions: refColumns })
  const refPane: PaneData = { ...d, columns: refColumns }
  const refHdr = refColumns === columns ? hdr : header(el, refPane)
  const refLate = refColumns === columns ? late : lateLines(el, refPane)
  const refHint = refColumns === columns ? hintRows : wholeText(el, 'hint', d.isFocused ? null : TEXT.focusHint, refColumns).rows
  const dirRows = dirOf(el, refPane).rows
  const reservedWith = (blank: number): number => refHdr.rows + refLate.length + refHint + 5 * (ROWS.HEAD - ROWS.BLANK + blank) + (ROWS.FOOTER - ROWS.BLANK + blank) + dirRows
  // a pane too short for the blank lines between the sections draws them without, before it falls back to the short form
  const blank = d.rows === undefined || d.rows >= leastRows(ref, reservedWith(ROWS.BLANK)) ? ROWS.BLANK : 0
  const reserved = reservedWith(blank)
  const rows = shares(ref, d.rows, reserved)
  const tabs = TEXT.tabs
  const costliest = costliestCrew(v)
  const open: Record<Key, () => void> = {
    stages: () => { k.onTab('crews'); if (!d.showDone) k.onToggleDone() },
    crews: () => k.onTab('crews'),
    spend: () => { k.onTab('crews'); if (costliest !== null && d.expanded !== costliest) k.onToggle(costliest) },
    move: () => k.onTab('move'),
    decisions: () => k.onTab('decisions'),
  }
  const names: Record<Key, [number, string, string, string]> = {
    stages: [1, TEXT.dashboard.sections.stages, S.stages, tabs.crews], crews: [2, TEXT.dashboard.sections.crews, S.crews, tabs.crews],
    spend: [3, TEXT.dashboard.sections.spend, S.spend, tabs.crews], move: [4, TEXT.dashboard.sections.move, S.move, tabs.move],
    decisions: [5, TEXT.dashboard.sections.decisions, S.decisions, tabs.decisions],
  }
  // too few rows to show every section's first items, with the frame, the five heads and the footer: the short form, whatever the width.
  // The short form draws the frame too when the rows hold it; a pane that holds even less draws the goal in one line.
  if (!reading && d.rows !== undefined && d.rows < leastRows(ref, reserved)) {
    const room = Object.fromEntries(SECTION_ORDER.map(key => {
      const [n, name, , tab] = names[key]
      return [key, columns - cells(`${TEXT.dashboard.head(n)}${name}`) - WIDTH.GAP - (WIDTH.KEY_PREFIX + cells(tab)) - 2 - WIDTH.RULE_MIN]
    })) as Record<Key, number>
    const withFrame = d.rows >= refHdr.rows + refLate.length + refHint + SECTION_ORDER.length + ROWS.FOOTER + dirRows
    const sums = summaries(el, v, room, withFrame, d.late)
    const withLine = d.rows >= ROWS.SHORT_FORM
    return (
      <Box flexDirection="column">
        {withFrame ? hdr.node : withLine && shortTitle(el, v, columns)}
        {withFrame && late}
        {withFrame && hint}
        {SECTION_ORDER.map(key => {
          const [n, name, digit, tab] = names[key]
          return sectionHead(el, n, name, digit, tab, columns, digit === (needs ? S.move : S.stages), open[key], sums[key])
        })}
        {footer(el, d, k, !withFrame, withFrame ? null : [!d.isFocused && <Text key="hint" color={TONE.attention}>{TEXT.dashboard.short.focusHint}</Text>, !withLine && d.isFocused && shortTitle(el, v, columns - keysWidth())])}
      </Box>
    )
  }
  const section = (key: Key, margin: boolean) => {
    const [n, name, digit, tab] = names[key]
    const focus = digit === (needs ? S.move : S.stages)
    return (
      <Box key={key} flexDirection="column" {...(margin ? { marginTop: blank } : {})} width={widths[key]}>
        {sectionHead(el, n, name, digit, tab, widths[key], focus, open[key])}
        {secs[key].draw(Math.min(ref[key].count(rows[key]), secs[key].count(rows[key])))}
      </Box>
    )
  }
  return (
    <Box flexDirection="column">
      {hdr.node}
      {late}
      {hint}
      {section('stages', true)}
      {section('crews', true)}
      {section('spend', true)}
      {side
        ? <Box flexDirection="row" columnGap={WIDTH.SECTION_GAP} marginTop={blank}>{section('move', false)}{section('decisions', false)}</Box>
        : [section('move', true), section('decisions', true)]}
      {footer(el, d, k, false, null, blank)}
    </Box>
  )
}
