// The one place the floor wraps text. A view that has a row budget wraps its text here, to the width it will be drawn in, and draws the lines
// it gets as single rows: the rows the budget charged are then the rows drawn. The rule is the one a wrapping Text follows: break at a space,
// keep the spaces inside a line, break a word wider than the line at the line's edge, and count the cells a character takes on screen.

const WIDE: [number, number][] = [
  [0x1100, 0x115f], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xac00, 0xd7a3],
  [0xf900, 0xfaff], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x1f300, 0x1f64f], [0x1f900, 0x1f9ff], [0x20000, 0x3fffd],
]
const ZERO = /^[\p{M}​-‍︎️]$/u

// The cells one character takes: 0 for a mark that joins the one before, 2 for a wide one, else 1.
function charCells(ch: string): number {
  if (ZERO.test(ch)) return 0
  const c = ch.codePointAt(0)!
  return WIDE.some(([a, b]) => c >= a && c <= b) ? 2 : 1
}

// The cells a string takes on screen.
export function cells(s: string): number {
  let n = 0
  for (const ch of s) n += charCells(ch)
  return n
}

// The first characters of `s` that take at most `w` cells, and the rest. At least one character goes in the first part, so a loop over the
// rest always ends.
function split(s: string, w: number): [string, string] {
  let n = 0
  let i = 0
  const chars = [...s]
  for (; i < chars.length; i++) {
    const c = charCells(chars[i]!)
    if (n + c > w && i > 0) break
    n += c
  }
  return [chars.slice(0, i).join(''), chars.slice(i).join('')]
}

// The lines `s` takes in `width` cells: always at least one, none wider than `width`.
export function wrapText(s: string, width: number): string[] {
  const w = Math.max(1, width)
  const out: string[] = []
  for (const para of s.split('\n')) {
    let line = ''
    for (const word of para.split(/(?<= )/)) {
      let rest = word
      // a line keeps the space it breaks at when it has room for it, so the lines read back as the text
      while (cells(line + rest.trimEnd()) > w && line !== '') { out.push(cells(line) > w ? line.trimEnd() : line); line = ''; rest = rest.trimStart() }
      while (cells(rest.trimEnd()) > w) { const [head, tail] = split(rest, w); out.push(head); rest = tail }
      line += rest
    }
    out.push(line.trimEnd())
  }
  return out
}

// A piece of a line: its text and how it is drawn; `lead` and `tail` are dim words that stay beside it.
export interface Part { text: string; color?: string; bold?: boolean; lead?: string; tail?: string }
const partCells = (p: Part): number => cells(p.lead ?? '') + cells(p.text) + cells(p.tail ?? '')

// The lines that `parts` take side by side with `gap` cells between them in `width` cells: a part that does not fit goes to the next line,
// and a part wider than a line is wrapped as text, each line of it keeping its style.
export function packParts(parts: Part[], width: number, gap: number): Part[][] {
  const lines: Part[][] = [[]]
  let used = 0
  for (const p of parts) {
    const w = partCells(p)
    const line = lines[lines.length - 1]!
    if (w <= width) {
      if (line.length > 0 && used + gap + w > width) { lines.push([p]); used = w } else { line.push(p); used += (line.length > 1 ? gap : 0) + w }
      continue
    }
    if (line.length > 0) lines.push([])
    const { lead, tail, ...style } = p
    const pieces = wrapText(`${lead ?? ''}${p.text}${tail ?? ''}`, width)
    pieces.forEach((text, i) => { if (i > 0) lines.push([]); lines[lines.length - 1]!.push({ ...style, text }) })
    used = cells(pieces[pieces.length - 1]!)
  }
  return lines
}
