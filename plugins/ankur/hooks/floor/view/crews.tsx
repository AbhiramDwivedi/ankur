import type { El, PaneCalls, PaneData, StageSum } from '../view.tsx'
import type { CrewView } from '../types.ts'
import { GAP, crewCounts, glyph, noCountsWord, stagesOf, verdictText } from '../view.tsx'
import { stuckActions } from '../actions.ts'
import { CREW_INDENT, crewKey, GLYPH, HOTKEY, INDENT, STATUS_TONE, TONE, WIDTH } from '../style.ts'
import { TEXT, agentWords, lineUp, markerWords, memberStateWords } from '../text.ts'
import { preview } from './preview.tsx'

type Tier = 'wide' | 'medium' | 'narrow'
const tierOf = (columns: number): Tier => (columns >= WIDTH.WIDE ? 'wide' : columns >= WIDTH.NARROW ? 'medium' : 'narrow')

const isFinished = (c: CrewView): boolean => c.status === 'merged' || c.status === 'dropped'
const statusWord = (c: CrewView): string => (c.stuck ? TEXT.stuck : (c.status ?? TEXT.crews.noStatus))
const toneOf = (c: CrewView) => STATUS_TONE[c.stuck ? 'stuck' : (c.status ?? 'planned')]

// The tone of a stage's glyph, by what the glyph says about the stage.
const stageTone = (g: string) =>
  g === GLYPH.stuck ? STATUS_TONE.stuck : g === GLYPH.merged ? STATUS_TONE.merged : g === GLYPH.running ? STATUS_TONE.running : STATUS_TONE.planned

// A crew's counts in words, zero parts dropped, then its QC verdict: "10 agents  2 QC rounds  13 check runs  1 retry  QC PASS".
// The counts are the dashboard's too (crewCounts), so a crew reads the same in both. A crew with no count says how it stands
// instead. Wraps between parts, so no part is ever cut or split: `width` is the cells the counts have.
function countParts(c: CrewView): string[] {
  const n = crewCounts(c)
  return [
    n.agents > 0 ? TEXT.crews.agents(n.agents) : '', n.qc > 0 ? TEXT.crews.qcRounds(n.qc) : '',
    n.checks > 0 ? TEXT.crews.checkRuns(n.checks) : '', n.retries > 0 ? TEXT.crews.retries(n.retries) : '',
  ].filter(p => p !== '')
}

// A running crew with no counts yet says what it is doing (its latest event) where the counts go, at every tier, never "not started".
const standsIn = (c: CrewView): boolean => c.status === 'running' && !c.stuck && c.latest !== null && c.latest !== '' && countParts(c).length === 0

function countsText(el: El, c: CrewView, width: number) {
  const { Box, Text } = el
  // the stand-in is drawn through verdictText, so a PASS or FAIL in it keeps its tone
  if (standsIn(c) && c.qc === null) return <Text wrap="wrap">{verdictText(el, c.latest as string)}</Text>
  const parts = standsIn(c) ? [c.latest as string] : countParts(c)
  const verdict = c.qc === null ? null : <Text>{TEXT.crews.qcVerdict} {verdictText(el, c.qc)}</Text>
  // the verdict is a part like the others, so it also stays whole: it is last, and drawn as its own styled Text
  const none = noCountsWord(c)
  const lines = lineUp([...(parts.length > 0 || none === null ? parts : [none]), ...(c.qc === null ? [] : [`${TEXT.crews.qcVerdict} ${c.qc}`])], width)
  const line = (l: string[], last: boolean) => (
    <Text wrap="wrap">
      {(verdict !== null && last ? l.slice(0, -1) : l).join(GAP)}
      {verdict !== null && last ? <Text>{l.length > 1 ? GAP : ''}{verdict}</Text> : null}
    </Text>
  )
  if (lines.length === 1) return line(lines[0]!, true)
  return (
    <Box flexDirection="column">
      {lines.map((l, i) => <Box key={`cl${i}`}>{line(l, i === lines.length - 1)}</Box>)}
    </Box>
  )
}

// One crew's row, laid out by the width of the pane. Only the latest text is cut, with an ellipsis.
function crewRow(el: El, c: CrewView, columns: number, onToggle: (slug: string) => void) {
  const { Box, Text, Button } = el
  const tone = toneOf(c)
  const mark = <Text color={tone}>{glyph(c)}</Text>
  const slug = <Button key={crewKey(c.slug)} plain onPress={() => onToggle(c.slug)}>{c.slug}</Button>
  const status = <Text bold={c.status === 'running' && !c.stuck} color={tone}>{statusWord(c)}</Text>
  const tier = tierOf(columns)
  const counts = <Box flexShrink={tier === 'narrow' ? 1 : 0} marginRight={2}>{countsText(el, c, columns - CREW_INDENT - WIDTH.GLYPH_COL)}</Box>
  const text = c.stuck ? c.stuck.detail : (c.latest ?? '')
  const latest = <Box flexGrow={1} flexShrink={1}><Text wrap="truncate-end" color={c.stuck ? TONE.attention : undefined}>{verdictText(el, text)}</Text></Box>
  if (tier === 'wide') {
    return (
      <Box key={`c${c.slug}`} flexDirection="row" paddingLeft={CREW_INDENT}>
        <Box width={WIDTH.GLYPH_COL} flexShrink={0}>{mark}</Box>
        <Box width={WIDTH.SLUG_COL} flexShrink={0}>{slug}</Box>
        <Box width={WIDTH.STATUS_COL} flexShrink={0}>{status}</Box>
        {counts}
        {standsIn(c) ? null : latest}
      </Box>
    )
  }
  return (
    <Box key={`c${c.slug}`} flexDirection="column" paddingLeft={CREW_INDENT}>
      <Box flexDirection="row">
        <Box width={WIDTH.GLYPH_COL} flexShrink={0}>{mark}</Box>
        <Box flexGrow={1} flexShrink={1}>{slug}</Box>
        <Box width={WIDTH.STATUS_COL} flexShrink={0}>{status}</Box>
      </Box>
      <Box paddingLeft={WIDTH.GLYPH_COL} flexDirection="row">
        {counts}
        {tier === 'medium' && !standsIn(c) ? latest : null}
      </Box>
    </Box>
  )
}

// What an expanded crew adds: its goal, the latest event and the stuck detail in full, one line per member (every check run in one),
// and the stuck actions with their preview.
function crewDetail(el: El, c: CrewView, d: PaneData, k: PaneCalls) {
  const { Box, Text, Button } = el
  const rows: any[] = []
  const indent = CREW_INDENT + INDENT
  const line = (key: string, text: unknown, props: Record<string, unknown> = {}) =>
    rows.push(<Box key={`${key}${c.slug}`} paddingLeft={indent}><Text wrap="wrap" {...props}>{text}</Text></Box>)
  if (c.goal) line('g', TEXT.crews.goal(c.goal))
  if (c.latest) line('l', verdictText(el, c.latest))
  if (c.stuck) line('d', c.stuck.detail, { color: TONE.attention })
  const runners = c.members.filter(m => m.type === 'ankur:runner')
  for (const m of c.members.filter(x => x.type !== 'ankur:runner')) {
    // under the line: a report's verdict or text, a tag, or what a stall says beyond its minutes
    const below = m.state === 'reported' && m.detail !== null ? markerWords(m.detail)
      : m.state === 'tagged' || (m.state === 'stalled' && !/^\d+ min$/.test(m.detail ?? '')) ? m.detail : null
    rows.push(
      <Box key={`m${c.slug}${m.name}`} flexDirection="column" paddingLeft={indent}>
        <Text wrap="wrap">{agentWords(m.name, c.slug)}{GAP}<Text dimColor>{memberStateWords(m.state, m.detail, isFinished(c))}</Text></Text>
        {below === null || below === '' ? null : (
          // a verdict alone is its own Text, so the word keeps its tone and bold
          <Box paddingLeft={INDENT}>{/^(PASS|FAIL)$/.test(below) ? verdictText(el, below) : <Text wrap="wrap">{verdictText(el, below)}</Text>}</Box>
        )}
      </Box>,
    )
  }
  if (runners.length > 0) {
    // the last verdict any check run reported, so a later run still working does not hide it
    let verdict: string | null = null
    for (const r of runners) {
      const found = r.state === 'reported' && r.detail !== null ? /\b(PASS|FAIL)\b/.exec(markerWords(r.detail))?.[1] : undefined
      if (found) verdict = found
    }
    rows.push(<Box key={`r${c.slug}`} paddingLeft={indent}><Text wrap="wrap">{verdictText(el, TEXT.crews.checkRunsLine(runners.length, verdict))}</Text></Box>)
  }
  if (c.members.length === 0 && noCountsWord(c) !== null) rows.push(<Box key={`n${c.slug}`} paddingLeft={indent}><Text dimColor>{noCountsWord(c)}</Text></Box>)
  // the crew's spend by role: "builder  10 spawns  4,120,331 tok  $12.40"
  for (const r of d.view.cost?.crews.find(x => x.crew === c.slug)?.roles ?? []) {
    rows.push(<Box key={`s${c.slug}${r.role}`} paddingLeft={indent}><Text wrap="wrap">{[r.role, TEXT.dashboard.spawns(r.spawns), TEXT.dashboard.tokens(r.tokens), TEXT.dashboard.usd(r.usd)].join(GAP)}</Text></Box>)
  }
  const acts = stuckActions(c)
  if (acts.length > 0) {
    rows.push(
      <Box key={`a${c.slug}`} flexDirection="row" flexWrap="wrap" columnGap={2} paddingLeft={indent}>
        {acts.map(a => (
          <Button key={`${a.key}${c.slug}`} plain hotkey={HOTKEY.actions[a.key as keyof typeof HOTKEY.actions]} onPress={() => k.onPreview(a.text)}>{a.label}</Button>
        ))}
      </Box>,
    )
    if (d.preview !== null && acts.some(a => a.text === d.preview)) rows.push(preview(el, d.preview, k, indent))
  }
  return rows
}

// The finished stages as ranges ("0–1, 3"), the way the folded summary line names them; a stage with no number reads as its own name.
function finishedLabel(stages: StageSum[]): { label: string; plural: boolean } {
  const nums = stages.flatMap(s => (s.stage === null ? [] : [s.stage]))
  const ranges: string[] = []
  for (let i = 0; i < nums.length; i++) {
    let j = i
    while (nums[j + 1] === nums[j]! + 1) j++
    ranges.push(j === i ? String(nums[i]) : `${nums[i]}${GLYPH.range}${nums[j]}`)
    i = j
  }
  if (nums.length < stages.length) ranges.push(TEXT.crews.unplanned)
  return { label: ranges.join(', '), plural: stages.length > 1 }
}

export function crews(el: El, d: PaneData, k: PaneCalls) {
  const { Box, Text, Button } = el
  const stages = stagesOf(d.view.crews)
  const finished = stages.filter(s => s.glyph === GLYPH.merged)
  // finished stages fold behind one summary line only while another stage is live; with none live they all show, and no toggle is drawn
  const folds = finished.length > 0 && finished.length < stages.length
  const shown = folds && !d.showDone ? stages.filter(s => s.glyph !== GLYPH.merged) : stages
  const rows: any[] = []
  for (const s of shown) {
    const name = s.stage === null ? TEXT.crews.unplanned : `${TEXT.crews.stage} ${s.stage}`
    if (s !== shown[0]) rows.push(<Box key={`b${s.stage}`} height={1} />)
    rows.push(
      <Text key={`h${s.stage}`} wrap="truncate-end">
        <Text color={stageTone(s.glyph)}>{s.glyph}</Text> <Text bold>{name}</Text>{GAP}<Text dimColor>{TEXT.crews.tally(s.crews.filter(c => c.status === 'merged').length, s.crews.length)}</Text>
      </Text>,
    )
    for (const c of s.crews) {
      rows.push(crewRow(el, c, d.columns, k.onToggle))
      if (d.expanded === c.slug) rows.push(...crewDetail(el, c, d, k))
    }
  }
  if (rows.length === 0) rows.push(<Text key="none" dimColor>{TEXT.crews.none}</Text>)
  // the crews that spent outside the plan (main, hotfix, unattributed): the tab's last group, after the plan's crews and the fold line
  const tail: any[] = []
  const planned = new Set(d.view.crews.map(c => c.slug))
  const outside = (d.view.cost?.crews ?? []).filter(c => !planned.has(c.crew))
  if (outside.length > 0) {
    tail.push(<Box key="ob" height={1} />, <Text key="oh" bold>{TEXT.dashboard.outsideCrews}</Text>)
    for (const c of outside) {
      tail.push(<Box key={`o${c.crew}`} paddingLeft={CREW_INDENT}><Text wrap="wrap">{[c.crew, TEXT.dashboard.tokens(c.tokens), TEXT.dashboard.usd(c.usd)].join(GAP)}</Text></Box>)
    }
  }
  let toggle = null
  if (folds) {
    const f = finishedLabel(finished)
    const merged = finished.reduce((a, s) => a + s.crews.filter(c => c.status === 'merged').length, 0)
    // folded: the summary is a Button too (a click on it shows the stages), and the hotkey sits before its own word, `f: Show`
    toggle = d.showDone ? (
      <Button key="done" plain dimColor hotkey={HOTKEY.crews.done} onPress={k.onToggleDone}>{TEXT.crews.fold}</Button>
    ) : (
      <Box key="done" flexDirection="row" columnGap={2}>
        <Button key="done-summary" plain onPress={k.onToggleDone}>{TEXT.crews.folded(f.label, f.plural, merged)}</Button>
        <Button key="done-show" plain hotkey={HOTKEY.crews.done} onPress={k.onToggleDone}>{TEXT.crews.show}</Button>
      </Box>
    )
  }
  return (
    <Box flexDirection="column">
      {rows}
      {toggle}
      {tail}
    </Box>
  )
}
