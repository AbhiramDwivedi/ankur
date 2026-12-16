import type { El } from '../view.tsx'
import { countsOf, stageWords } from '../view.tsx'
import type { FloorView } from '../types.ts'
import { TONE, WIDTH } from '../style.ts'
import { TEXT, cutAtWord } from '../text.ts'
import { setupOf, setupStage } from '../setup.ts'

// Cells a string takes: one per character (code point), as the engine counts them.
const cells = (s: string) => [...s].length

// The title as far as `room` cells allow, never over TITLE_MAX: whole, cut at a word with `…`, or null below BAND_MIN_GOAL.
// With `whole` (the band of a followed run) a title that does not fit is left out, never cut: that band carries no cut mark.
function fitGoal(goal: string, room: number, whole: boolean): string | null {
  if (room < WIDTH.BAND_MIN_GOAL) return null
  if (whole && cells(goal) > Math.min(room, WIDTH.TITLE_MAX)) return null
  return cutAtWord(goal, Math.min(room, WIDTH.TITLE_MAX))
}

// Cells the band has, from AbovePrompt's props: bodyColumns, which is the column less the engine's mark.
export const bandColumns = (props: { bodyColumns?: number }): number =>
  props.bodyColumns ?? WIDTH.BAND_FALLBACK_COLUMNS - WIDTH.BAND_MARK

// One line: name, goal, where the run stands in words, counts, the Floor button. The button reads /floor, the command that opens
// the floor from the prompt; it takes enter or a click once the band has the keys (ctrl+x tab), and has no letter of its own,
// since a letter there read as a key that works from the prompt, and it does not. The goal takes what the rest leaves and is the only part cut.
export function band(el: El, v: FloorView, onOpen: () => void, columns: number, floorKey: string) {
  const { Box, Text, Button } = el
  // a run that is over draws one dim line and the /floor button: no stage words, no counts
  if (v.finishedAt !== null) {
    return (
      <Box flexDirection="row" gap={WIDTH.BAND_GAP}>
        <Text dimColor wrap="truncate-end">{TEXT.band.lastFinished(v.finishedAt.slice(0, 10))}</Text>
        <Box flexShrink={0}><Button key={floorKey} plain onPress={onOpen}>{TEXT.band.floor}</Button></Box>
      </Box>
    )
  }
  const n = countsOf(v)
  const allMerged = n.total > 0 && n.merged === n.total
  // a run whose plan is not approved yet (no crews, or only planned ones) says what its setup is doing, and a question card
  // waiting on the client counts as a need
  const pre = setupOf(v)
  const stage = stageWords(v.crews)
  const tail: { key: string; text: string; tone?: typeof TONE.attention; bold?: boolean }[] = [
    ...(n.total === 0 || pre !== null
      ? [{ key: 'planning', text: pre === null ? TEXT.band.planning : setupStage(pre) },
          ...(pre !== null && pre.agents.length > 0 ? [{ key: 'running', text: TEXT.setup.agents(pre.agents.length) }] : [])]
      : [
          ...(stage === null ? [] : [{ key: 'timeline', text: stage }]),
          ...(allMerged ? [{ key: 'merged', text: TEXT.band.allMerged(n.total) }] : n.running > 0 ? [{ key: 'running', text: `${n.running} ${TEXT.running}` }] : []),
        ]),
    ...(n.stuck > 0 ? [{ key: 'stuck', text: `${n.stuck} ${TEXT.stuck}`, tone: TONE.attention, bold: true }] : []),
    ...(n.needs > 0 ? [{ key: 'need', text: `${n.needs} ${TEXT.needYou}`, tone: TONE.attention }] : []),
    ...(pre?.asking != null ? [{ key: 'asking', text: TEXT.setup.askingShort(pre.asking.questions), tone: TONE.attention }] : []),
    // the run being shown is not this session's: its own run is over, and the band says when
    ...(v.own != null ? [{ key: 'own', text: TEXT.finished(v.own.finishedAt.slice(0, 10)) }] : []),
  ]
  const mark = v.own != null ? TEXT.band.live : null
  const floorCells = cells(TEXT.band.floor)
  // Parts give way in a set order when the rest overruns the line: the goal, then the timeline, the name, the running count and the stuck count.
  // The need-you count and the Floor key stay, so the band never wraps.
  let shown = tail
  let showName = true
  const fixedOf = () => [...(showName ? [TEXT.band.name] : []), ...(mark === null ? [] : [mark]), ...shown.map(t => t.text)].reduce((a, t) => a + cells(t), floorCells)
    + WIDTH.BAND_GAP * (shown.length + (showName ? 1 : 0) + (mark === null ? 0 : 1))
  const fits = () => fixedOf() + WIDTH.BAND_SLACK <= columns
  const dropPart = (...keys: string[]) => { if (fixedOf() > columns) shown = shown.filter(t => !keys.includes(t.key)) }
  if (!fits()) shown = shown.filter(t => t.key !== 'timeline')
  if (!fits()) showName = false
  dropPart('running', 'merged')
  dropPart('stuck', 'planning')
  const room = columns - WIDTH.BAND_SLACK - fixedOf() - WIDTH.BAND_GAP
  // the goal goes first, so it never comes back once a lower part has gone
  const goal = shown !== tail || !showName ? null : fitGoal(v.goal ?? TEXT.band.noGoal, room, mark !== null)
  return (
    <Box flexDirection="row" gap={WIDTH.BAND_GAP}>
      {showName && <Box flexShrink={0}><Text bold>{TEXT.band.name}</Text></Box>}
      {mark !== null && <Box flexShrink={0}><Text bold color={TONE.done}>{mark}</Text></Box>}
      {goal !== null && <Text dimColor wrap="truncate-end">{goal}</Text>}
      {shown.map(t => <Box key={t.key} flexShrink={0}><Text color={t.tone} bold={t.bold}>{t.text}</Text></Box>)}
      <Box flexShrink={0}><Button key={floorKey} plain onPress={onOpen}>{TEXT.band.floor}</Button></Box>
    </Box>
  )
}
