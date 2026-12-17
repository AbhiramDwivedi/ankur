// Which garden to draw, the night one or the day one, from what the session can tell about the terminal's background.
// The engine gives a mod no reading of the terminal's own background colour (Claude Code asks the terminal itself, with an
// OSC 11 query, but keeps the answer), so the floor goes by these, first that says:
//   1. ANKUR_GARDEN_LOOK, `light` or `dark`: the person's own word, for a terminal nothing else here reads right.
//   2. Claude Code's theme (the `/config` row `theme`): a light theme (`light`, `light-daltonized`, `light-ansi`) draws the
//      day garden, a dark one the night garden. `auto` (match terminal) and a custom theme say nothing the floor can read.
//   3. COLORFGBG, `fg;bg` or `fg;x;bg`, which rxvt, Konsole and iTerm2 set: a background of 7 or 9 to 15 is light.
//      Windows Terminal, macOS Terminal, kitty and Ghostty do not set it.
//   4. Else dark, the garden as it always was.
// Pure: register.tsx reads the three values with its `$` and hands them in.
import type { Look } from '../types.ts'

export const LOOK_ENV = 'ANKUR_GARDEN_LOOK'

export interface LookSignals {
  own?: unknown
  theme?: unknown
  colorFgBg?: unknown
}

// The person's own word: `light` or `dark`, any case, else nothing.
export function ownLook(v: unknown): Look | null {
  if (typeof v !== 'string') return null
  const w = v.trim().toLowerCase()
  return w === 'light' || w === 'dark' ? w : null
}

// Claude Code's theme setting: `light…` is light, `dark…` is dark; `auto`, a custom theme or nothing says nothing.
export function themeLook(v: unknown): Look | null {
  if (typeof v !== 'string') return null
  const w = v.trim().toLowerCase()
  return w.startsWith('light') ? 'light' : w.startsWith('dark') ? 'dark' : null
}

// COLORFGBG's background: its last field, an ANSI colour number. 0 to 6 and 8 are dark, 7 and 9 to 15 light; `default` or
// anything else says nothing.
export function colorFgBgLook(v: unknown): Look | null {
  if (typeof v !== 'string') return null
  const last = v.trim().split(';').pop() ?? ''
  if (!/^\d+$/.test(last)) return null
  const n = Number(last)
  if (n > 15) return null
  return n === 7 || n >= 9 ? 'light' : 'dark'
}

export function lookOf(s: LookSignals): Look {
  return ownLook(s.own) ?? themeLook(s.theme) ?? colorFgBgLook(s.colorFgBg) ?? 'dark'
}
