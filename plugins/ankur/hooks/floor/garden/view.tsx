// The Garden tab: the run drawn as a hillside (scene.ts), then the crews' names and phases under their plants, the stages,
// what got done and what waits on the person. The picture is an Image where the terminal shows images and half-block cells
// where it does not; register.tsx learns which by blitting the first frame, and animates it.
import type { El, PaneCalls, PaneData } from '../view.tsx'
import { GLYPH, TONE } from '../style.ts'
import { TEXT } from '../text.ts'
import { frameOf, type Size } from './frame.ts'
import { BURST_SECONDS, gardenOf } from './scene.ts'
import { cut, doneParts, phaseTone, phaseWord, slots, stageWidth, clock } from './labels.ts'
import { setupOf } from '../setup.ts'
import { setup } from '../view/setup.tsx'

// The key of the garden's picture: register.tsx blits frames to it.
export const GARDEN_KEY = 'garden'
// Rows the picture never goes below or above, and the rows the lines under it take.
export const SCENE_MIN_ROWS = 8
export const SCENE_MAX_ROWS = 22
const BELOW_ROWS = 16

export function sceneRows(rows: number | undefined): number {
  return Math.max(SCENE_MIN_ROWS, Math.min(SCENE_MAX_ROWS, (rows ?? SCENE_MAX_ROWS + BELOW_ROWS) - BELOW_ROWS))
}

// What one draw of the garden needs beyond the view: the time for the motion, the burst of a crew that just bloomed, and
// whether it is the night garden or the day one.
export function paintOf(d: Pick<PaneData, 'bloomed' | 'nowMs' | 'expanded' | 'look'>) {
  const age = d.bloomed === null ? null : (d.nowMs - d.bloomed.at) / 1000
  return {
    t: d.nowMs / 1000,
    bloomed: d.bloomed !== null && age !== null && age >= 0 && age < BURST_SECONDS ? { slug: d.bloomed.slug, age } : null,
    selected: d.expanded,
    look: d.look ?? 'dark',
  }
}

export function sizeOf(d: Pick<PaneData, 'columns' | 'rows' | 'cellPixels'>): Size {
  return { columns: Math.max(20, d.columns), rows: sceneRows(d.rows), ...(d.cellPixels ? { cellPixels: d.cellPixels } : {}) }
}

export function garden(el: El, d: PaneData, k: PaneCalls) {
  const { Box, Text, Button, Image, Raster } = el
  const v = d.view
  const g = gardenOf(v)
  const size = sizeOf(d)
  const frame = frameOf(g, size, d.pictures, paintOf(d))
  const merged = v.crews.filter(c => c.status === 'merged').length
  const picture = frame.kind === 'image'
    ? <Image key={GARDEN_KEY} source={{ rgba: frame.rgba, width: frame.width, height: frame.height }} columns={size.columns} rows={size.rows}
        alt={TEXT.garden.alt(merged, v.crews.length)} />
    : <Raster key={GARDEN_KEY} cells={frame.cells} columns={size.columns} rows={size.rows} />
  const row = slots(g, size.columns)
  const names = (
    <Box flexDirection="row">
      {row.map(({ plant, width }) => (
        <Box key={`gn${plant.slug}`} width={width} flexShrink={0} justifyContent="center">
          {plant.planning === true
            ? <Text wrap="truncate-end">{cut(plant.slug, width - 1)}</Text>
            : (
              <Button key={`garden${plant.slug}`} plain onPress={() => k.onOpenCrew(plant.slug)}>
                <Text bold={plant.slug === d.expanded} wrap="truncate-end">{cut(plant.slug, width - 1)}</Text>
              </Button>
            )}
        </Box>
      ))}
    </Box>
  )
  const phases = (
    <Box flexDirection="row">
      {row.map(({ plant, width }) => (
        <Box key={`gp${plant.slug}`} width={width} flexShrink={0} justifyContent="center">
          <Text color={phaseTone(plant)} dimColor={phaseTone(plant) === undefined} wrap="truncate-end">{cut(phaseWord(plant), width - 1)}</Text>
        </Box>
      ))}
    </Box>
  )
  const stages = (
    <Box flexDirection="row">
      {g.stages.map((st, i) => {
        const width = stageWidth(st, size.columns)
        return (
          <Box key={`gs${i}`} width={width} flexShrink={0} paddingLeft={1}>
            <Text dimColor wrap="truncate-end">{cut(g.planning === true ? TEXT.garden.planningStage : TEXT.garden.stage(st.stage, st.state), width - 2)}</Text>
          </Box>
        )
      })}
    </Box>
  )
  const parts = doneParts(v, g.planning === true)
  const needs = v.needs
  // a run that is planning: what its main session is doing, under the shoots of its agents
  const pre = g.planning === true ? setupOf(v) : null
  return (
    <Box flexDirection="column">
      {picture}
      {names}
      {phases}
      {stages}
      <Text> </Text>
      {pre !== null && setup(el, d, pre)}
      {pre !== null && <Text> </Text>}
      {g.done
        ? <Text bold color={TONE.done}>{TEXT.garden.allBloom}</Text>
        : (
          <Text>
            <Text bold>{pre !== null ? TEXT.garden.soFarHead : TEXT.garden.doneHead}</Text>
            {pre === null && v.approvedAt !== null && <Text dimColor>{'  '}{TEXT.garden.tally.since(clock(v.approvedAt))}</Text>}
            {pre !== null && v.cost !== null && v.cost.since !== null && <Text dimColor>{'  '}{TEXT.garden.tally.sinceStart(clock(v.cost.since))}</Text>}
          </Text>
        )}
      {parts.length > 0 ? <Text wrap="wrap">{parts.join('  ·  ')}</Text> : <Text dimColor>{TEXT.garden.tally.nothingYet}</Text>}
      {needs.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          <Text bold color={TONE.attention}>{GLYPH.need} {TEXT.garden.needs(needs.length)}</Text>
          {needs.slice(0, 3).map(n => (
            <Text key={`gneed${n.id}`} wrap="truncate-end">{'  '}{n.ref !== null ? <Text dimColor>{n.ref}: </Text> : null}{n.title}</Text>
          ))}
        </Box>
      )}
      <Box marginTop={1} flexDirection="column">
        <Text dimColor wrap="wrap">{pre !== null ? TEXT.garden.legend : `${TEXT.garden.hint}  ${TEXT.garden.legend}`}</Text>
      </Box>
    </Box>
  )
}
