// One frame of the garden for the terminal: RGBA pixels for an Image, or half-block cells for a Raster where the terminal
// shows no images. The cell picture is its own small pixel-art painting of the same scene (cellWords), not the big one shrunk. The render hook draws the first frame; the animation tick blits the next ones at the same size.
import type { Look, Pictures } from '../types.ts'
import { COLORS, LEAVES, paint, type Garden, type Paint } from './scene.ts'
import { base64, mix, type Rgb } from './canvas.ts'

// The most pixels one picture holds: four bytes each stays well under the engine's 2 MiB for an Image, and a frame paints fast.
export const MAX_PIXELS = 360_000
// Pixels per cell when the terminal does not say its cell size.
const CELL = { width: 8, height: 16 }

export interface Size { columns: number; rows: number; cellPixels?: { width: number; height: number } }

// The picture's pixel size for a box of cells: the cell's own proportion, scaled down to fit MAX_PIXELS.
export function pixelsOf(size: Size): { w: number; h: number } {
  const cw = size.cellPixels?.width ?? CELL.width
  const ch = size.cellPixels?.height ?? CELL.height
  let w = size.columns * cw
  let h = size.rows * ch
  const k = Math.min(1, Math.sqrt(MAX_PIXELS / Math.max(1, w * h)))
  w = Math.max(1, Math.floor(w * k))
  h = Math.max(1, Math.floor(h * k))
  return { w, h }
}

export type Frame = { kind: 'image'; rgba: string; width: number; height: number } | { kind: 'cells'; cells: string }

const UPPER_HALF = 0x2580
const SPACE = 0x20

// The cell picture is painted this many times finer each way, then averaged down to one colour per half cell: shapes keep
// their true coverage instead of a pixel picked at random, which is what drew speckles and broken edges.
export const CELL_GRAIN = 4

// One step of a terminal that sends 4,096 colours: 16 levels a channel. Every colour of the cell picture is chosen on this
// grid, so the picture looks the same in a terminal that cuts colours down to it (as one Windows setup did) and in one
// that shows every colour, and the sky falls into even bands rather than ragged ones.
const LEVEL = 17
const onGrid = (c: Rgb): Rgb => [Math.round(c[0] / LEVEL) * LEVEL, Math.round(c[1] / LEVEL) * LEVEL, Math.round(c[2] / LEVEL) * LEVEL]

// How many bands the sky takes, top to bottom.
const SKY_BANDS = 5

// The colours the cell picture may use: the sky's bands and the hills at this hour of the run, and the scene's own colours,
// all on the grid. Each paint pixel takes the nearest, so a soft edge or a faint glow settles on a flat colour, as pixel art
// does. `sky` and `ground` are the open sky and the open ground (hills, soil, beds) the scene's things are drawn over; a hill
// that would land on a sky band's colour moves a step off it, so the hills keep their outline at every hour.
export interface CellPalette { all: Rgb[]; sky: Rgb[]; ground: Rgb[] }

export function cellPalette(g: Garden, look: Look = 'dark'): CellPalette {
  const C = COLORS[look]
  const dawn = g.done ? 1 : g.progress
  const top = mix(C.nightTop, C.dawnTop, dawn)
  const mid = mix(C.nightMid, C.dawnMid, dawn)
  const low = mix(C.nightLow, C.dawnLow, dawn * 0.85)
  const sky: Rgb[] = []
  for (let i = 0; i < SKY_BANDS; i++) {
    const t = (i + 0.5) / SKY_BANDS
    const c = onGrid(t < 0.55 ? mix(top, mid, t / 0.55) : mix(mid, low, (t - 0.55) / 0.45))
    if (!sky.some(q => same(q, c))) sky.push(c)
  }
  const hills: Rgb[] = []
  for (const h of [mix(C.hillFar, C.hillFarDawn, dawn), mix(C.hillNear, C.hillNearDawn, dawn)]) {
    let c = onGrid(h)
    // step a hill off any sky band or the other hill, lighter first, so it never melts into them
    for (let n = 1; [...sky, ...hills].some(q => same(q, c)) && n < 8; n++) c = offGrid(onGrid(h), n % 2 === 1 ? (n + 1) / 2 : -n / 2)
    hills.push(c)
  }
  const ground = [...hills, onGrid(C.soil), onGrid(C.bed)]
  const own = [
    C.grass, C.wall, C.slab, C.stem, C.stemFrozen, C.frost, C.petal,
    C.petalEdge, C.heart, C.bud, C.red, C.shoot, C.seed, C.mound, C.compost, C.cross,
    C.lantern, C.post, C.firefly, C.stoneBloom, C.stoneBud, C.stoneFrozen, C.stoneRed,
    C.stoneAhead, C.sun, C.dawnGlow, C.star, C.mark, ...Object.values(LEAVES[look]),
  ].map(onGrid)
  const all: Rgb[] = []
  for (const c of [...sky, ...ground, ...own]) if (!all.some(q => same(q, c))) all.push(c)
  return { all, sky, ground: ground.filter((c, i) => ground.findIndex(q => same(q, c)) === i) }
}

const same = (a: Rgb, b: Rgb): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2]
// a grid colour moved n steps on every channel, kept inside 0..255
const offGrid = (c: Rgb, n: number): Rgb => c.map(v => Math.min(255, Math.max(0, v + n * LEVEL))) as unknown as Rgb

// The nearest palette colour, by a distance that weighs the channels as the eye does (the "redmean" approximation).
export function nearest(c: Rgb, palette: Rgb[]): Rgb {
  let best = palette[0]
  let bestD = Infinity
  for (const q of palette) {
    const r = (c[0] + q[0]) / 2
    const dr = c[0] - q[0]
    const dg = c[1] - q[1]
    const db = c[2] - q[2]
    const d = (2 + r / 256) * dr * dr + 4 * dg * dg + (2 + (255 - r) / 256) * db * db
    if (d < bestD) {
      bestD = d
      best = q
    }
  }
  return best
}

// Stars, as text in the cells of open sky: a dot for most, a plus for the bright few, fewer toward dawn and none near the summit.
// The day garden has none.
const STAR = { dim: 0x00b7, bright: 0x2b } as const
const STAR_EVERY = 28

export function frameOf(g: Garden, size: Size, mode: Pictures, p: Paint): Frame {
  if (mode === 'image') {
    const { w, h } = pixelsOf(size)
    const c = paint(g, w, h, p)
    return { kind: 'image', rgba: base64(new Uint8Array(c.px.buffer, c.px.byteOffset, c.px.byteLength)), width: w, height: h }
  }
  return { kind: 'cells', cells: base64(new Uint8Array(cellWords(g, size, p).buffer)) }
}

// The cells of the picture: three words each (code point, colour, background), the upper half block in the top half cell's
// colour over the bottom one's, with stars as text where both halves are the same open sky.
export function cellWords(g: Garden, size: Size, p: Paint): Uint32Array {
  const { columns, rows } = size
  const k = CELL_GRAIN
  const W = columns * k
  const H = rows * 2 * k
  const c = paint(g, W, H, { ...p, grain: k, stars: false })
  const look = p.look ?? 'dark'
  const pal = cellPalette(g, look)
  const n = pal.all.length
  const key = (q: Rgb): number => (q[0] << 16) | (q[1] << 8) | q[2]
  const keys = pal.all.map(key)
  // the open ground and sky: a half cell shows a thing drawn over them (a stem, a petal, the grass) once it covers a third of it
  const isGround = new Uint8Array(n)
  const isSky = new Uint8Array(n)
  pal.all.forEach((q, i) => {
    if (pal.sky.some(s => same(s, q))) isSky[i] = isGround[i] = 1
    if (pal.ground.some(s => same(s, q))) isGround[i] = 1
  })
  // each paint pixel takes its nearest palette colour (as an index) once per raw colour
  const snapped = new Uint8Array(W * H)
  const memo = new Map<number, number>()
  for (let i = 0; i < W * H; i++) {
    const raw = (c.px[i * 4] << 16) | (c.px[i * 4 + 1] << 8) | c.px[i * 4 + 2]
    let q = memo.get(raw)
    if (q === undefined) {
      q = keys.indexOf(key(nearest([c.px[i * 4], c.px[i * 4 + 1], c.px[i * 4 + 2]], pal.all)))
      memo.set(raw, q)
    }
    snapped[i] = q
  }
  // a half cell takes the colour most of its pixels hold, or a thing over the open ground once it covers a third
  const H2 = rows * 2
  const halves = new Uint8Array(columns * H2)
  const counts = new Uint16Array(n)
  for (let y = 0; y < H2; y++) {
    for (let x = 0; x < columns; x++) {
      counts.fill(0)
      for (let yy = y * k; yy < (y + 1) * k; yy++) for (let xx = x * k; xx < (x + 1) * k; xx++) counts[snapped[yy * W + xx]]++
      let most = 0
      let thing = -1
      for (let i = 0; i < n; i++) {
        if (counts[i] > counts[most]) most = i
        if (!isGround[i] && counts[i] > 0 && (thing < 0 || counts[i] > counts[thing])) thing = i
      }
      halves[y * columns + x] = thing >= 0 && counts[thing] * 3 >= k * k ? thing : most
    }
  }
  // a lone half cell of something over open ground is a speck the eye reads as noise: it takes the ground most around it
  // (left, right, up, down, first counted wins a tie); past the picture's edge counts as ground
  const cleaned = halves.slice()
  const near = [0, 0, 0, 0]
  for (let y = 0; y < H2; y++) {
    for (let x = 0; x < columns; x++) {
      if (isGround[halves[y * columns + x]]) continue
      let lone = true
      let m = 0
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const xx = x + dx
        const yy = y + dy
        if (xx < 0 || yy < 0 || xx >= columns || yy >= H2) continue
        const q = halves[yy * columns + xx]
        if (!isGround[q]) { lone = false; break }
        near[m++] = q
      }
      if (!lone || m === 0) continue
      let best = near[0]
      let bestN = 0
      for (let i = 0; i < m; i++) {
        let t = 0
        for (let j = 0; j < m; j++) if (near[j] === near[i]) t++
        if (t > bestN) [best, bestN] = [near[i], t]
      }
      cleaned[y * columns + x] = best
    }
  }
  const dawn = g.done ? 1 : g.progress
  const summitX = g.summit * columns
  const words = new Uint32Array(columns * rows * 3)
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const ti = cleaned[y * 2 * columns + x]
      const bi = cleaned[(y * 2 + 1) * columns + x]
      const top = keys[ti]
      const bottom = keys[bi]
      const o = (y * columns + x) * 3
      const cell = y * columns + x
      const open = ti === bi && isSky[ti] === 1
      const star = open && look === 'dark' && y < rows * 0.6 && Math.abs(x - summitX) > columns * 0.12 ? starAt(cell, dawn, p.t) : null
      if (star !== null) {
        words[o] = star
        words[o + 1] = key(onGrid(mix(COLORS.dark.star, pal.all[ti], star === STAR.dim ? 0.35 : 0)))
        words[o + 2] = top
      } else {
        words[o] = open ? SPACE : UPPER_HALF
        words[o + 1] = top
        words[o + 2] = bottom
      }
    }
  }
  return words
}


// The star in cell n, if any: the same cells every frame, thinning as the dawn comes; a few twinkle between dot and plus.
function starAt(n: number, dawn: number, t: number): number | null {
  const r = rand(n)
  // none once the sun is up, as the picture shows none at dawn
  if (r >= (1 - dawn) / STAR_EVERY) return null
  const bright = rand(n + 7919) < 0.25
  const twinkle = rand(n + 104729) < 0.3 && Math.sin(t * 1.3 + n) > 0.6
  return bright !== twinkle ? STAR.bright : STAR.dim
}

// A repeatable scatter in 0..1.
const rand = (i: number): number => {
  const s = Math.sin(i * 12.9898 + 78.233) * 43758.5453
  return s - Math.floor(s)
}
