// The garden: a run drawn as a hillside. Each stage is a step up the hill, left to right, and the summit is "done".
// Each crew is a plant on its stage's step: a seed while planned, a shoot that grows as its agents report, a bud once
// QC passes, a bloom once merged, frost while it is stuck, a composted mound once dropped. Leaves take the colour of the
// model each agent ran on. The sky lightens toward dawn as crews merge, and the sun rises over the summit when the run
// is done. A row of stones under the grass is what got done: lit for merged or passed work, dim for work still ahead.
// Before the plan is approved and while it has no crews, the hillside holds the planning instead: a shoot per ankur agent the
// main session runs (the design engineer, the checkers), and the plan itself as a seed, a bud once it waits for approval.
// Pure functions of the view: no `$`, no clock (the time comes in as `t`).
import type { CrewView, FloorView, Look, SetupView } from '../types.ts'
import { Canvas, hex, mix, type Rgb } from './canvas.ts'

export type Phase = 'seed' | 'growing' | 'bud' | 'red' | 'bloom' | 'composted' | 'frozen'

export interface PlantSpot {
  slug: string
  stage: number | null
  // the plant's centre, as a share of the picture's width
  x: number
  // the left and right edges of the plant's slot, as shares of the width: its label fits between them
  x0: number
  x1: number
  // the ground under it, as a share of the picture's height from the top
  ground: number
  phase: Phase
  // how far a growing shoot has come, 0..1: the share of its agents that reported
  growth: number
  // one model family per agent that ran, in order: the leaves' colours
  models: Family[]
  stuckMinutes: number | null
  // an inbox item waits on this crew: a lantern hangs beside it
  lantern: boolean
  // a plant of the planning (an agent, or the plan), not a crew: its name opens nothing
  planning?: true
}

export interface StageSpot { stage: number | null; x0: number; x1: number; ground: number; state: 'bloom' | 'growing' | 'ahead' }

export interface Garden {
  plants: PlantSpot[]
  stages: StageSpot[]
  // where the summit's peak stands, as a share of the width
  summit: number
  // merged or dropped crews over all: the dawn
  progress: number
  done: boolean
  // the run is still planning: the plants are its agents and the plan, on one step
  planning?: true
}

export type Family = 'opus' | 'sonnet' | 'haiku' | 'fable' | 'other'

export const family = (model: string | null): Family | null => {
  if (model === null || model === '') return null
  const m = model.toLowerCase()
  return m.includes('opus') ? 'opus' : m.includes('sonnet') ? 'sonnet' : m.includes('haiku') ? 'haiku' : m.includes('fable') ? 'fable' : 'other'
}

// The colours of one look, by name; the scene holds no other literal. The night garden is for a dark terminal: a night sky
// that lightens toward dawn as crews merge. The day garden is for a light one: a pale morning sky that turns to a clear day,
// with darker stems, frost and marks so they show against it, and no stars.
const DARK = {
  nightTop: hex('#070a1c'), nightMid: hex('#14143a'), nightLow: hex('#271f4a'),
  dawnTop: hex('#1d2150'), dawnMid: hex('#5b3d72'), dawnLow: hex('#e0926f'),
  star: hex('#e9ecff'), dawnGlow: hex('#ffb07a'), sun: hex('#ffd98a'),
  hillFar: hex('#1d1c42'), hillFarDawn: hex('#4c3660'), hillNear: hex('#16142f'), hillNearDawn: hex('#3a2a4a'),
  soil: hex('#211913'), bed: hex('#2e241b'), grass: hex('#5aa86d'), wall: hex('#3a2e26'), slab: hex('#776a60'),
  stem: hex('#5fbf86'), stemFrozen: hex('#a8d8ea'), frost: hex('#dff4ff'), frostGlow: hex('#7fb8ff'),
  petal: hex('#f7b3cd'), petalEdge: hex('#d9729a'), heart: hex('#ffd36b'), bloomGlow: hex('#ff8fbf'),
  bud: hex('#f08cb0'), red: hex('#ff5a5a'), shoot: hex('#7ff0c8'),
  seed: hex('#f5c35b'), mound: hex('#4a3a2c'), compost: hex('#3b322c'), cross: hex('#9a8f88'),
  lantern: hex('#ffc861'), post: hex('#8a7d74'), firefly: hex('#fff2a8'),
  stoneBloom: hex('#f39ab5'), stoneBud: hex('#8fd694'), stoneGrow: hex('#f5c35b'), stoneFrozen: hex('#9fd8ff'), stoneRed: hex('#ff6b6b'),
  stoneAhead: hex('#4a4140'),
  // the mark over the crew the person has open
  mark: hex('#e9ecff'),
}

export type Colors = { readonly [K in keyof typeof DARK]: Rgb }

const LIGHT: Colors = {
  nightTop: hex('#a9bfdc'), nightMid: hex('#c9d6ea'), nightLow: hex('#e9dccf'),
  dawnTop: hex('#6fb1e6'), dawnMid: hex('#b4d9f2'), dawnLow: hex('#fde7b0'),
  star: hex('#ffffff'), dawnGlow: hex('#fff1c4'), sun: hex('#ffc23d'),
  hillFar: hex('#9fb5a6'), hillFarDawn: hex('#8fc48b'), hillNear: hex('#86a58e'), hillNearDawn: hex('#74b06d'),
  soil: hex('#a27a52'), bed: hex('#b88d62'), grass: hex('#3f8f4e'), wall: hex('#7a5c42'), slab: hex('#a8927c'),
  stem: hex('#2f8a55'), stemFrozen: hex('#4f8fb3'), frost: hex('#3f7fae'), frostGlow: hex('#9ccbff'),
  petal: hex('#f08fb6'), petalEdge: hex('#c24f7f'), heart: hex('#e0a21a'), bloomGlow: hex('#ffc2dc'),
  bud: hex('#d95c8c'), red: hex('#d93636'), shoot: hex('#1f9f72'),
  seed: hex('#c98a12'), mound: hex('#7d5c3f'), compost: hex('#6e5a4a'), cross: hex('#4e433c'),
  lantern: hex('#e8961a'), post: hex('#5e5249'), firefly: hex('#d9a400'),
  stoneBloom: hex('#d9638f'), stoneBud: hex('#3f9e52'), stoneGrow: hex('#c98a12'), stoneFrozen: hex('#3f8fcf'), stoneRed: hex('#d93f3f'),
  stoneAhead: hex('#8c7c6c'),
  mark: hex('#2b3550'),
}

export const COLORS: Record<Look, Colors> = { dark: DARK, light: LIGHT }
// The night garden's colours, as the scene drew before it had a day garden.
export const COLOR: Colors = DARK

export const LEAVES: Record<Look, Record<Family, Rgb>> = {
  dark: { opus: hex('#a98bfa'), sonnet: hex('#4fd6c2'), haiku: hex('#f2c14e'), fable: hex('#f27cb8'), other: hex('#7fcf8f') },
  light: { opus: hex('#7b5ce6'), sonnet: hex('#1a9e88'), haiku: hex('#c99212'), fable: hex('#d94c92'), other: hex('#43a057') },
}
export const LEAF = LEAVES.dark

const SUMMIT = 0.08
const BASE_GROUND = 0.88
const TOP_GROUND = 0.5

export function phaseOf(c: CrewView): Phase {
  if (c.status === 'dropped') return 'composted'
  if (c.status === 'merged') return 'bloom'
  if (c.stuck) return 'frozen'
  if (c.status === 'running') return c.qc === 'PASS' ? 'bud' : c.qc === 'FAIL' ? 'red' : 'growing'
  return 'seed'
}

// The share of a crew's agents that reported: the members after the project manager, against the estimate when it is larger.
export function growthOf(c: CrewView): number {
  const agents = c.members.filter(m => m.type !== null && !/project-manager/.test(m.type))
  const reported = agents.filter(m => /report|done|finished|exited/.test(m.state)).length
  const of = Math.max(c.estAgents ?? 0, agents.length, 1)
  return Math.min(1, reported / of)
}

const needsCrew = (v: FloorView, slug: string): boolean =>
  v.needs.some(n => n.ref === slug || n.title.includes(slug) || n.detail.includes(slug))

// The most shoots the planning step holds: past it the oldest agents are left out, the plan always shows.
const PLANNING_MAX = 6
// The name under the plan's own plant.
export const PLAN_PLANT = 'the plan'

// A plant's name in words: `ankur:design-engineer` reads design engineer, as the setup lines write it.
const agentWords = (type: string): string => type.replace(/^[a-z0-9-]+:/, '').replace(/-/g, ' ')

// The planning as a garden: one step, a growing shoot per agent at work (newest kept), and the plan, a seed while it is drafted and a
// bud once it waits for approval. A question waiting on the client hangs a lantern by the plan.
export function planningOf(s: SetupView): Garden {
  const agents = s.agents.slice(-(PLANNING_MAX - 1))
  const named = new Map<string, number>()
  const list: Omit<PlantSpot, 'x' | 'x0' | 'x1' | 'ground'>[] = agents.map(a => {
    const words = agentWords(a.type)
    const n = (named.get(words) ?? 0) + 1
    named.set(words, n)
    const fam = family(a.model)
    return { slug: n === 1 ? words : `${words} ${n}`, stage: null, phase: 'growing', growth: 0.5, models: fam === null ? [] : [fam], stuckMinutes: null, lantern: false, planning: true }
  })
  list.push({
    slug: PLAN_PLANT, stage: null, phase: s.stage === 'approval' ? 'bud' : 'seed', growth: 0, models: [], stuckMinutes: null,
    lantern: s.asking !== null || s.stage === 'approval', planning: true,
  })
  const w = 1 - SUMMIT
  const slot = w / list.length
  const plants = list.map((p, i) => ({ ...p, x: slot * (i + 0.5), x0: slot * i, x1: slot * (i + 1), ground: BASE_GROUND }))
  return { plants, stages: [{ stage: null, x0: 0, x1: w, ground: BASE_GROUND, state: 'growing' }], summit: 1 - SUMMIT / 2, progress: 0, done: false, planning: true }
}

// Where everything stands: the steps, the plants on them and the summit, as shares of the picture.
export function gardenOf(v: FloorView): Garden {
  // a run that is planning and has no crews yet grows its planning
  if (v.source === 'run' && v.finishedAt === null && v.crews.length === 0 && v.setup !== undefined && v.setup !== null) return planningOf(v.setup)
  const by = new Map<number | null, CrewView[]>()
  for (const c of v.crews) {
    const list = by.get(c.stage) ?? []
    list.push(c)
    by.set(c.stage, list)
  }
  const order = [...by.entries()].sort(([a], [b]) => (a ?? 1e9) - (b ?? 1e9))
  const weights = order.map(([, list]) => Math.max(2.3, list.length))
  const total = weights.reduce((a, b) => a + b, 0) || 1
  const rise = order.length > 1 ? Math.min(0.09, (BASE_GROUND - TOP_GROUND) / (order.length - 1)) : 0
  const stages: StageSpot[] = []
  const plants: PlantSpot[] = []
  let x = 0
  order.forEach(([stage, list], k) => {
    const w = (weights[k] / total) * (1 - SUMMIT)
    const ground = BASE_GROUND - k * rise
    const phases = list.map(phaseOf)
    const state = phases.every(p => p === 'bloom' || p === 'composted') ? 'bloom' : phases.every(p => p === 'seed') ? 'ahead' : 'growing'
    stages.push({ stage, x0: x, x1: x + w, ground, state })
    const slot = w / list.length
    list.forEach((c, i) => {
      const fams = c.members.map(m => family(m.model)).filter((f): f is Family => f !== null)
      plants.push({
        slug: c.slug, stage, x: x + slot * (i + 0.5), x0: x + slot * i, x1: x + slot * (i + 1), ground,
        phase: phases[i], growth: growthOf(c), models: fams, stuckMinutes: c.stuck ? c.stuck.minutes : null,
        lantern: needsCrew(v, c.slug),
      })
    })
    x += w
  })
  const finished = v.crews.filter(c => c.status === 'merged' || c.status === 'dropped').length
  const done = v.finishedAt !== null || (v.crews.length > 0 && finished === v.crews.length)
  return { plants, stages, summit: 1 - SUMMIT / 2, progress: v.crews.length === 0 ? 0 : finished / v.crews.length, done }
}

// A repeatable scatter: the same stars every frame.
const rand = (i: number): number => {
  const s = Math.sin(i * 127.1 + 311.7) * 43758.5453
  return s - Math.floor(s)
}

export interface Paint {
  // seconds: the clock fireflies, sway and twinkle run on
  t: number
  // a crew that just merged and how many seconds ago: its petals burst for a few seconds
  bloomed?: { slug: string; age: number } | null
  // a crew to light from above, the one the person has open
  selected?: string | null
  // paint pixels per pixel the person will see: above 1 the picture is averaged down to coarse cells afterwards, so every
  // stroke is kept at least one seen pixel wide and the shapes are drawn larger, or they would average away
  grain?: number
  // false leaves the stars out: the cell picture draws its stars as text instead (frame.ts)
  stars?: boolean
  // the night garden (dark, the default) or the day garden (light): look.ts picks it from the terminal
  look?: Look
}

export const BURST_SECONDS = 6

// Design units in paint pixels. On a coarse grid (grain above 1) the shapes are drawn larger, so a leaf or a bloom still spans
// a few of the pixels the person sees.
export const scaleOf = (h: number, grain = 1): number => Math.max(0.3, h / 260, grain > 1 ? grain * COARSE_SCALE : 0)
const COARSE_SCALE = 0.42

// Paints the garden into a w by h canvas.
export function paint(g: Garden, w: number, h: number, p: Paint): Canvas {
  const grain = Math.max(1, p.grain ?? 1)
  const look = p.look ?? 'dark'
  const C = COLORS[look]
  const c = new Canvas(w, h, grain === 1)
  // design units: about one pixel at 260 rows of picture, never too thin to show on a coarse grid
  const s = scaleOf(h, grain)
  const lw = (n: number) => Math.max(grain, n * s)
  const dawn = g.done ? 1 : g.progress
  // the sky
  c.vgradient(0, h, [
    [0, mix(C.nightTop, C.dawnTop, dawn)],
    [0.55, mix(C.nightMid, C.dawnMid, dawn)],
    [1, mix(C.nightLow, C.dawnLow, dawn * 0.85)],
  ])
  const sx = g.summit * w
  const lastGround = (g.stages[g.stages.length - 1]?.ground ?? BASE_GROUND) * h
  const peakY = lastGround - 0.13 * h
  c.glow(sx, peakY, w * 0.5, C.dawnGlow, 0.12 + 0.5 * dawn, 0.75)
  // stars, fading as the dawn comes and near the summit; the day garden has none
  for (let i = 0; i < (p.stars === false || look === 'light' ? 0 : 140); i++) {
    const x = rand(i) * w
    const y = rand(i + 500) * h * 0.62
    const near = Math.hypot(x - sx, y - peakY) / w
    const a = (1 - 0.85 * dawn) * Math.min(1, near * 2.5) * (0.35 + 0.65 * rand(i + 900)) * (0.75 + 0.25 * Math.sin(p.t * 1.3 + i))
    if (a > (h < 120 ? 0.45 : 0.04)) c.circle(x, y, Math.max(0.5, 0.7 * s * (0.6 + rand(i + 77))), C.star, a)
  }
  // the sun, once the run is done
  if (g.done) {
    c.glow(sx, peakY - 14 * s, w * 0.2, C.sun, 0.55)
    // the faint rays need the fine grid: on cells they come out as grey streaks, so the sun shows bare there
    for (let i = 0; i < (grain === 1 ? 9 : 0); i++) {
      const a = Math.PI * (1.05 + i * 0.1)
      const r0 = 30 * s
      const r1 = (70 + 25 * (i % 2)) * s
      c.line(sx + Math.cos(a) * r0, peakY - 14 * s + Math.sin(a) * r0, sx + Math.cos(a) * r1, peakY - 14 * s + Math.sin(a) * r1, lw(1.4), C.sun, 0.4)
    }
    c.circle(sx, peakY - 14 * s, 20 * s, C.sun, 1)
  }
  // two far hills
  c.under(x => h * (0.6 + 0.045 * Math.sin((x / w) * 6.1 + 1.2) + 0.02 * Math.sin((x / w) * 17)), mix(C.hillFar, C.hillFarDawn, dawn), 0.9)
  c.under(x => h * (0.7 + 0.04 * Math.sin((x / w) * 4.3 + 3.1)), mix(C.hillNear, C.hillNearDawn, dawn), 0.9)
  // the summit: a rounded crest past the last step
  const sx0 = (g.stages[g.stages.length - 1]?.x1 ?? 1 - 0.08) * w
  c.under(x => {
    const u = Math.min(1, Math.max(0, (x - sx0) / (w - sx0)))
    return lastGround - (peakY > 0 ? (lastGround - peakY) * Math.pow(Math.sin(Math.PI * Math.min(1, u * 1.0)), 1.4) : 0)
  }, C.soil, 1, sx0, w)
  for (let x = Math.floor(sx0); x < w; x++) {
    const u = Math.min(1, Math.max(0, (x + 0.5 - sx0) / (w - sx0)))
    const y = lastGround - (lastGround - peakY) * Math.pow(Math.sin(Math.PI * u), 1.4)
    c.circle(x + 0.5, y, lw(1.1) / 2, C.grass, 0.9)
  }
  // the beacon on the peak: dim until done
  c.line(sx, peakY, sx, peakY - 22 * s, lw(1.2), C.post, 0.8)
  c.circle(sx, peakY - 24 * s, 3.2 * s, g.done ? C.sun : C.post, g.done ? 1 : 0.6)
  if (g.done) c.glow(sx, peakY - 24 * s, 26 * s, C.sun, 0.6)
  // the steps
  g.stages.forEach((st, k) => {
    const x0 = st.x0 * w
    const x1 = st.x1 * w
    const y = st.ground * h
    c.rect(x0, y, x1 + 1, h, C.soil)
    c.vgradientRect(x0, y, x1 + 1, y + 0.07 * h, C.bed, C.soil)
    c.rect(x0, y - lw(1.2) / 2, x1, y + lw(1.2) / 2, C.grass)
    if (k > 0) {
      const prev = g.stages[k - 1].ground * h
      c.rect(x0 - 4 * s, y, x0 + 2 * s, prev + 1, C.wall)
      for (let j = 1; j <= 3; j++) {
        const sy = y + ((prev - y) * j) / 4
        c.rect(x0 - 7 * s + j * 1.5 * s, sy - 1.2 * s, x0 + 2 * s, sy + 1.2 * s, C.slab, 0.85)
      }
    }
  })
  // the stones under the grass: what got done, lit; what is ahead, dim
  for (const pl of g.plants) {
    const x = pl.x * w
    const y = pl.ground * h + 0.035 * h
    const col = pl.phase === 'bloom' ? C.stoneBloom : pl.phase === 'bud' ? C.stoneBud : pl.phase === 'growing' ? C.stoneGrow
      : pl.phase === 'frozen' ? C.stoneFrozen : pl.phase === 'red' ? C.stoneRed : C.stoneAhead
    const lit = pl.phase !== 'seed' && pl.phase !== 'composted'
    if (lit) c.glow(x, y, 12 * s, col, 0.35)
    c.ellipse(x, y, 5 * s, 2.4 * s, 0, col, lit ? 0.95 : 0.6)
  }
  // the plant the person has open, lit from above
  for (const pl of g.plants) if (pl.slug === p.selected) {
    const x = pl.x * w
    const y = pl.ground * h
    // the coarse grid of cells has no soft light, and a light sky shows none: a small mark points down at the plant instead
    if (grain > 1 || look === 'light') {
      const top = y * 0.18
      const k = Math.max(grain, 2 * s)
      c.line(x - k * 1.5, top, x + k * 1.5, top, k, C.mark, 1)
      c.line(x, top, x, top + k * 2, k, C.mark, 1)
      continue
    }
    for (let yy = Math.floor(y * 0.25); yy < y; yy++) {
      const half = 6 * s + ((yy - y * 0.25) / (y * 0.75)) * 26 * s
      for (let xx = Math.floor(x - half); xx <= x + half; xx++) c.add(xx, yy, C.star, 0.05 * (1 - Math.abs(xx - x) / half))
    }
  }
  for (const pl of g.plants) plant(c, C, pl, w, h, s, p, grain)
  return c
}

function plant(c: Canvas, C: Colors, pl: PlantSpot, w: number, h: number, s: number, p: Paint, grain: number): void {
  const x = pl.x * w
  const y = pl.ground * h
  const lw = (n: number) => Math.max(grain, n * s)
  if (pl.phase === 'seed') {
    c.ellipse(x, y, 7 * s, 2.5 * s, 0, C.mound)
    c.glow(x, y - 2 * s, 9 * s, C.seed, 0.25)
    c.circle(x, y - 1.5 * s, 1.8 * s, C.seed)
    if (pl.lantern) lantern(c, C, x, y, s, h, p.t, grain)
    return
  }
  if (pl.phase === 'composted') {
    c.ellipse(x, y, 9 * s, 3 * s, 0, C.compost)
    c.line(x - 3 * s, y - 9 * s, x + 3 * s, y - 3 * s, lw(1.2), C.cross, 0.8)
    c.line(x + 3 * s, y - 9 * s, x - 3 * s, y - 3 * s, lw(1.2), C.cross, 0.8)
    return
  }
  // room above the ground, kept below the top of the picture
  const room = Math.min(0.46 * h, y - 0.1 * h)
  const frac = pl.phase === 'bloom' ? 1 : pl.phase === 'bud' ? 0.86 : pl.phase === 'red' ? 0.5 + 0.3 * pl.growth
    : pl.phase === 'frozen' ? 0.35 + 0.45 * pl.growth : 0.3 + 0.55 * pl.growth
  const height = room * frac
  const frozen = pl.phase === 'frozen'
  const sway = frozen ? 0 : Math.sin(p.t * 0.9 + pl.x * 13) * 2.2 * s
  // the stem: a soft S, swaying at the tip
  const at = (u: number): [number, number] => [x + Math.sin(u * 2.4) * 3 * s * (1 - u) + sway * u * u, y - height * u]
  const stem = frozen ? C.stemFrozen : C.stem
  const N = 14
  for (let i = 0; i < N; i++) {
    const [ax, ay] = at(i / N)
    const [bx, by] = at((i + 1) / N)
    c.line(ax, ay, bx, by, lw(2.2 - (i / N) * 0.8), stem, 1)
  }
  // leaves, one per agent that ran, coloured by its model
  const leafOf = LEAVES[p.look ?? 'dark']
  const leaves = pl.models.length > 0 ? pl.models.slice(0, 7) : (['other', 'other'] as Family[])
  leaves.forEach((f, i) => {
    const u = 0.22 + (0.6 * (i + 0.5)) / leaves.length
    const [lx, ly] = at(u)
    const side = i % 2 === 0 ? 1 : -1
    const col = frozen ? mix(leafOf[f], C.frost, 0.6) : leafOf[f]
    c.ellipse(lx + side * 6 * s, ly - 1.5 * s, 7 * s, 2.6 * s, side * -0.5, col, 0.95)
  })
  const [tx, ty] = at(1)
  if (pl.phase === 'bloom') {
    c.glow(tx, ty, 34 * s, C.bloomGlow, 0.45)
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + p.t * 0.05
      c.ellipse(tx + Math.cos(a) * 6.5 * s, ty + Math.sin(a) * 6.5 * s, 6.5 * s, 3.4 * s, a, C.petalEdge, 1)
      c.ellipse(tx + Math.cos(a) * 6.5 * s, ty + Math.sin(a) * 6.5 * s, 5.6 * s, 2.7 * s, a, C.petal, 1)
    }
    c.circle(tx, ty, 2.8 * s, C.heart)
  } else if (pl.phase === 'bud') {
    c.glow(tx, ty, 18 * s, C.bloomGlow, 0.35)
    c.ellipse(tx, ty - 2 * s, 3.2 * s, 5.5 * s, 0, C.bud)
  } else if (pl.phase === 'red') {
    c.glow(tx, ty, 16 * s, C.red, 0.4)
    c.circle(tx, ty, 2.8 * s, C.red)
  } else if (frozen) {
    c.glow(x, y - height * 0.5, height * 0.6, C.frostGlow, 0.18, 1.2)
    for (let i = 0; i < 3; i++) {
      const [fx, fy] = at(0.3 + i * 0.2)
      const r = 4 * s
      for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI
        c.line(fx - Math.cos(a) * r, fy - Math.sin(a) * r, fx + Math.cos(a) * r, fy + Math.sin(a) * r, lw(0.9), C.frost, 0.9)
      }
    }
    c.circle(tx, ty, 2.2 * s, C.frost)
  } else {
    c.glow(tx, ty, 14 * s, C.shoot, 0.35)
    c.ellipse(tx + 3 * s, ty, 5 * s, 2.2 * s, -0.4, C.shoot)
  }
  // fireflies round a plant at work
  if (pl.phase === 'growing' || pl.phase === 'bud') {
    for (let i = 0; i < 3; i++) {
      const a = p.t * (0.5 + 0.17 * i) + i * 2.1 + pl.x * 9
      const fx = tx + Math.cos(a) * (14 + 5 * i) * s
      const fy = ty + height * 0.25 + Math.sin(a * 1.3) * (10 + 6 * i) * s
      const tw = 0.55 + 0.45 * Math.sin(p.t * 3 + i * 1.7)
      c.glow(fx, fy, 7 * s, C.firefly, 0.5 * tw)
      c.circle(fx, fy, 1.1 * s, C.firefly, tw)
    }
  }
  if (pl.lantern) lantern(c, C, x, y, s, h, p.t, grain)
  // a crew that just merged: its petals burst outward and fade
  if (p.bloomed && p.bloomed.slug === pl.slug && p.bloomed.age < BURST_SECONDS) {
    const k = p.bloomed.age / BURST_SECONDS
    const fade = 1 - k
    c.ring(tx, ty, (14 + 60 * k) * s, lw(1.2), C.petal, 0.5 * fade)
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + rand(i) * 0.4
      const r = (12 + (40 + 30 * rand(i + 3)) * k) * s
      c.ellipse(tx + Math.cos(a) * r, ty + Math.sin(a) * r + 20 * k * k * s, 3 * s, 1.5 * s, a + k * 4, C.petal, fade)
    }
  }
}

// A lantern on a crook post beside a crew that waits on the person.
function lantern(c: Canvas, C: Colors, x: number, y: number, s: number, h: number, t: number, grain: number): void {
  const px = x + 16 * s
  const top = y - Math.min(0.3 * h, 70 * s)
  const lw = Math.max(grain, 1.3 * s)
  c.line(px, y, px, top, lw, C.post, 0.9)
  for (let i = 0; i < 8; i++) {
    const a0 = Math.PI + (i / 8) * Math.PI
    const a1 = Math.PI + ((i + 1) / 8) * Math.PI
    const r = 6 * s
    c.line(px + r + Math.cos(a0) * r, top + Math.sin(a0) * r, px + r + Math.cos(a1) * r, top + Math.sin(a1) * r, lw, C.post, 0.9)
  }
  const lx = px + 12 * s
  const ly = top + 8 * s
  const pulse = 0.8 + 0.2 * Math.sin(t * 2.2)
  c.glow(lx, ly, 30 * s, C.lantern, 0.55 * pulse)
  c.ellipse(lx, ly, 3.6 * s, 5 * s, 0, C.lantern, 1)
}
