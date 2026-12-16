// A small RGBA canvas the garden paints on: pure arithmetic over a byte array, no host call, so the render hook, the
// animation tick and the tests all paint the same way. Every shape blends with soft edges (one pixel of coverage).
export type Rgb = [number, number, number]

export const hex = (h: string): Rgb => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]
export const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n)

export class Canvas {
  readonly px: Uint8ClampedArray
  readonly w: number
  readonly h: number
  // false leaves out soft light (glow, add): on a coarse grid it averages into muddy halos rather than a glow
  readonly lights: boolean
  constructor(w: number, h: number, lights = true) {
    this.w = w
    this.h = h
    this.lights = lights
    this.px = new Uint8ClampedArray(w * h * 4)
    for (let i = 3; i < this.px.length; i += 4) this.px[i] = 255
  }

  // Lays colour c over one pixel with alpha a (0..1).
  blend(x: number, y: number, c: Rgb, a: number): void {
    if (a <= 0 || x < 0 || y < 0 || x >= this.w || y >= this.h) return
    const i = (y * this.w + x) * 4
    const k = a >= 1 ? 1 : a
    this.px[i] += (c[0] - this.px[i]) * k
    this.px[i + 1] += (c[1] - this.px[i + 1]) * k
    this.px[i + 2] += (c[2] - this.px[i + 2]) * k
  }

  // Adds light: brightens toward c, as a glow does.
  add(x: number, y: number, c: Rgb, a: number): void {
    if (!this.lights || a <= 0 || x < 0 || y < 0 || x >= this.w || y >= this.h) return
    const i = (y * this.w + x) * 4
    this.px[i] += c[0] * a
    this.px[i + 1] += c[1] * a
    this.px[i + 2] += c[2] * a
  }

  // A vertical gradient over the rows y0..y1, through the stops (each [at 0..1, colour]).
  vgradient(y0: number, y1: number, stops: [number, Rgb][]): void {
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(this.h, Math.ceil(y1)); y++) {
      const t = (y - y0) / Math.max(1, y1 - y0)
      let j = 0
      while (j < stops.length - 2 && t > stops[j + 1][0]) j++
      const [a, ca] = stops[j]
      const [b, cb] = stops[j + 1]
      const c = mix(ca, cb, clamp01((t - a) / Math.max(1e-6, b - a)))
      for (let x = 0; x < this.w; x++) this.blend(x, y, c, 1)
    }
  }

  // Fills everything below the curve y = top(x), with a soft top edge.
  under(top: (x: number) => number, c: Rgb, a = 1, x0 = 0, x1 = this.w): void {
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(this.w, Math.ceil(x1)); x++) {
      const y = top(x + 0.5)
      const yi = Math.floor(y)
      this.blend(x, yi, c, a * (1 - (y - yi)))
      for (let yy = yi + 1; yy < this.h; yy++) this.blend(x, yy, c, a)
    }
  }

  // A rectangle shaded from colour a at its top to colour b at its bottom.
  vgradientRect(x0: number, y0: number, x1: number, y1: number, a: Rgb, b: Rgb): void {
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(this.h, Math.ceil(y1)); y++) {
      const c = mix(a, b, clamp01((y - y0) / Math.max(1, y1 - y0)))
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(this.w, Math.ceil(x1)); x++) this.blend(x, y, c, 1)
    }
  }

  rect(x0: number, y0: number, x1: number, y1: number, c: Rgb, a = 1): void {
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(this.h, Math.ceil(y1)); y++) {
      const cy = clamp01(Math.min(y + 1, y1) - Math.max(y, y0))
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(this.w, Math.ceil(x1)); x++) {
        const cx = clamp01(Math.min(x + 1, x1) - Math.max(x, x0))
        this.blend(x, y, c, a * cx * cy)
      }
    }
  }

  circle(cx: number, cy: number, r: number, c: Rgb, a = 1): void {
    for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y++) {
      for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy)
        this.blend(x, y, c, a * clamp01(r - d + 0.5))
      }
    }
  }

  // A ring of width lw.
  ring(cx: number, cy: number, r: number, lw: number, c: Rgb, a = 1): void {
    for (let y = Math.floor(cy - r - lw); y <= cy + r + lw; y++) {
      for (let x = Math.floor(cx - r - lw); x <= cx + r + lw; x++) {
        const d = Math.abs(Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - r)
        this.blend(x, y, c, a * clamp01(lw / 2 - d + 0.5))
      }
    }
  }

  // Soft light falling off from the centre: the glow of a bloom, a lantern, the dawn.
  glow(cx: number, cy: number, r: number, c: Rgb, a: number, sy = 1): void {
    if (!this.lights || r <= 0 || a <= 0) return
    for (let y = Math.max(0, Math.floor(cy - r * sy)); y <= Math.min(this.h - 1, cy + r * sy); y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(this.w - 1, cx + r); x++) {
        const d = Math.hypot((x + 0.5 - cx) / r, (y + 0.5 - cy) / (r * sy))
        if (d < 1) this.add(x, y, c, a * (1 - d) * (1 - d))
      }
    }
  }

  // A line of width lw with round ends.
  line(x0: number, y0: number, x1: number, y1: number, lw: number, c: Rgb, a = 1): void {
    const h = lw / 2
    const dx = x1 - x0
    const dy = y1 - y0
    const len2 = dx * dx + dy * dy || 1e-6
    for (let y = Math.floor(Math.min(y0, y1) - h - 1); y <= Math.max(y0, y1) + h + 1; y++) {
      for (let x = Math.floor(Math.min(x0, x1) - h - 1); x <= Math.max(x0, x1) + h + 1; x++) {
        const px = x + 0.5
        const py = y + 0.5
        const t = clamp01(((px - x0) * dx + (py - y0) * dy) / len2)
        const d = Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy))
        this.blend(x, y, c, a * clamp01(h - d + 0.5))
      }
    }
  }

  // A filled ellipse of half-axes rx, ry turned by angle (radians): a leaf, a petal, a bud.
  ellipse(cx: number, cy: number, rx: number, ry: number, angle: number, c: Rgb, a = 1): void {
    const r = Math.max(rx, ry) + 1
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    for (let y = Math.floor(cy - r); y <= cy + r; y++) {
      for (let x = Math.floor(cx - r); x <= cx + r; x++) {
        const px = x + 0.5 - cx
        const py = y + 0.5 - cy
        const u = (px * cos + py * sin) / Math.max(0.5, rx)
        const v = (-px * sin + py * cos) / Math.max(0.5, ry)
        const d = Math.sqrt(u * u + v * v)
        // the edge's width in pixels, roughly: one pixel of soft edge at any size
        const edge = (1 - d) * Math.min(rx, ry) + 0.5
        this.blend(x, y, c, a * clamp01(edge))
      }
    }
  }
}

// Base64 of bytes, with the engine's own encoder where it has one.
export function base64(bytes: Uint8Array): string {
  const own = (bytes as unknown as { toBase64?: () => string }).toBase64
  if (typeof own === 'function') return own.call(bytes)
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  let i = 0
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
    out += A[(n >> 18) & 63] + A[(n >> 12) & 63] + A[(n >> 6) & 63] + A[n & 63]
  }
  if (i < bytes.length) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8)
    out += A[(n >> 18) & 63] + A[(n >> 12) & 63] + (i + 1 < bytes.length ? A[(n >> 6) & 63] : '=') + '='
  }
  return out
}
