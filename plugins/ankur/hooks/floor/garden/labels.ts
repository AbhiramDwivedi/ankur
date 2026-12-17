// The words under the garden's picture: each crew's name and phase in its plant's slot, each stage under its step, and the
// tallies of what got done. Plain functions, so the tests and the preview read them as the pane draws them.
import type { FloorView } from '../types.ts'
import { GLYPH, TONE } from '../style.ts'
import { TEXT } from '../text.ts'
import type { Garden, PlantSpot, StageSpot } from './scene.ts'

// The columns each plant's slot spans under the picture, left to right, and the summit's columns after them.
export function slots(g: Garden, columns: number): { plant: PlantSpot; width: number }[] {
  let at = 0
  return g.plants.map(p => {
    const end = Math.round(p.x1 * columns)
    const width = Math.max(1, end - at)
    at += width
    return { plant: p, width }
  })
}

export const cut = (t: string, n: number): string => (n <= 0 ? '' : t.length <= n ? t : n === 1 ? GLYPH.ellipsis : `${t.slice(0, n - 1)}${GLYPH.ellipsis}`)

export const phaseWord = (p: PlantSpot): string =>
  p.phase === 'frozen' ? TEXT.garden.phase.frozen(p.stuckMinutes ?? 0) : TEXT.garden.phase[p.phase]

export const phaseTone = (p: PlantSpot) =>
  p.phase === 'frozen' ? TONE.attention : p.phase === 'bloom' ? TONE.done : p.phase === 'red' ? TONE.fail : undefined

export const clock = (iso: string): string => {
  const t = new Date(iso)
  const h = t.getHours()
  return `${h % 12 === 0 ? 12 : h % 12}:${String(t.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

// Whether the run's spend counts from before the plan's approval (the cost summary counts from the run's start, its planning included).
const withPlanning = (v: FloorView): boolean =>
  v.cost !== null && v.cost.since !== null && v.approvedAt !== null && Date.parse(v.cost.since) < Date.parse(v.approvedAt)

// The tallies of what got done, as words, the spend last. `planning`: the run has no crews yet, so no bloom count.
export function doneParts(v: FloorView, planning = false): string[] {
  const merged = v.crews.filter(c => c.status === 'merged').length
  const dropped = v.crews.filter(c => c.status === 'dropped').length
  const qc = v.crews.filter(c => c.qc === 'PASS').length
  const t = TEXT.garden.tally
  const usd = v.cost?.run.usd ?? null
  return [
    planning ? '' : t.bloom(merged), qc > 0 ? t.qc(qc) : '', v.decisions.length > 0 ? t.decisions(v.decisions.length) : '',
    v.adrs.length > 0 ? t.adrs(v.adrs.length) : '', dropped > 0 ? t.composted(dropped) : '',
    usd === null ? '' : planning ? t.spentPlanning(TEXT.dashboard.usd(usd)) : withPlanning(v) ? t.spentWithPlanning(TEXT.dashboard.usd(usd)) : t.spent(TEXT.dashboard.usd(usd)),
  ].filter(p => p !== '')
}

// The columns a stage's label spans: its step's width in cells.
export const stageWidth = (st: StageSpot, columns: number): number => Math.max(1, Math.round(st.x1 * columns) - Math.round(st.x0 * columns))
