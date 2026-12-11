// One frame of the garden for the terminal: RGBA pixels for an Image, or half-block cells for a Raster where the terminal
// shows no images. The render hook draws the first frame; the animation tick blits the next ones at the same size.
import type { Pictures } from '../types.ts'
import { base64 } from './canvas.ts'
import { paint, type Garden, type Paint } from './scene.ts'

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

export function frameOf(g: Garden, size: Size, mode: Pictures, p: Paint): Frame {
  if (mode === 'image') {
    const { w, h } = pixelsOf(size)
    const c = paint(g, w, h, p)
    return { kind: 'image', rgba: base64(new Uint8Array(c.px.buffer, c.px.byteOffset, c.px.byteLength)), width: w, height: h }
  }
  // two pixels a cell, one above the other: the upper half block in the top pixel's colour over the bottom pixel's
  const c = paint(g, size.columns, size.rows * 2, p)
  const words = new Uint32Array(size.columns * size.rows * 3)
  for (let y = 0; y < size.rows; y++) {
    for (let x = 0; x < size.columns; x++) {
      const i = ((y * 2) * size.columns + x) * 4
      const j = ((y * 2 + 1) * size.columns + x) * 4
      const o = (y * size.columns + x) * 3
      words[o] = UPPER_HALF
      words[o + 1] = (c.px[i] << 16) | (c.px[i + 1] << 8) | c.px[i + 2]
      words[o + 2] = (c.px[j] << 16) | (c.px[j + 1] << 8) | c.px[j + 2]
    }
  }
  return { kind: 'cells', cells: base64(new Uint8Array(words.buffer)) }
}
