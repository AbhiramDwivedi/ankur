// Which garden to draw, the night one or the day one, from what the session can tell about the terminal's background.
// The engine gives a mod no reading of the terminal's own background colour (Claude Code asks the terminal itself, with an
// OSC 11 query, but keeps the answer), so the floor goes by these, first that says:
//   1. ANKUR_GARDEN_LOOK, `light` or `dark`: the person's own word, for a terminal nothing else here reads right.
//   2. Claude Code's theme (the `/config` row `theme`): a light theme (`light`, `light-daltonized`, `light-ansi`) draws the
//      day garden, a dark one the night garden. `auto` (match terminal) and a custom theme say nothing the floor can read.
//   3. COLORFGBG, `fg;bg` or `fg;x;bg`, which rxvt, Konsole and iTerm2 set: a background of 7 or 9 to 15 is light.
//      Windows Terminal, macOS Terminal, kitty and Ghostty do not set it. iTerm2 sets it when the tab opens, so it does
//      not follow a change of profile in an open tab.
//   4. The computer's own light or dark appearance, read only when none of the above says: macOS `defaults read -g
//      AppleInterfaceStyle`, the Windows `AppsUseLightTheme` setting (also from WSL), GNOME's `color-scheme`. It is the
//      desktop's mode, not the terminal's colours, but a terminal with nothing else to say (Terminal.app's default profile,
//      iTerm2 set to follow the system, Windows Terminal with a light and a dark scheme) mostly follows it.
//   5. Else dark, the garden as it always was.
// Pure: register.tsx reads the values with its `$` and hands them in; it runs the system command only when 1 to 3 say nothing.
import type { Look } from '../types.ts'

export const LOOK_ENV = 'ANKUR_GARDEN_LOOK'

export interface LookSignals {
  own?: unknown
  theme?: unknown
  colorFgBg?: unknown
  // the computer's appearance, as systemLook read it; null or absent when it was not read or said nothing
  system?: Look | null
}

export type Platform = 'macos' | 'windows' | 'wsl' | 'linux' | 'unknown'

// The command that reads the computer's appearance on this platform, or null where there is none to run.
export function systemCommand(platform: unknown): string[] | null {
  if (platform === 'macos') return ['defaults', 'read', '-g', 'AppleInterfaceStyle']
  const reg = ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', '/v', 'AppsUseLightTheme']
  if (platform === 'windows') return ['reg', ...reg]
  if (platform === 'wsl') return ['reg.exe', ...reg]
  if (platform === 'linux') return ['gsettings', 'get', 'org.gnome.desktop.interface', 'color-scheme']
  return null
}

// What that command's result says. macOS: `Dark` is dark; the key missing (exit 1, "does not exist") is light. Windows:
// AppsUseLightTheme 0x0 is dark, 0x1 light. GNOME: 'prefer-dark' is dark, 'prefer-light' light; 'default' says nothing,
// since KDE and others leave it there whatever their own mode. Anything else, a failed command included, says nothing.
export function systemLook(platform: unknown, r: { exitCode?: unknown; stdout?: unknown; stderr?: unknown } | null | undefined): Look | null {
  if (r === null || r === undefined) return null
  const out = typeof r.stdout === 'string' ? r.stdout.trim() : ''
  const err = typeof r.stderr === 'string' ? r.stderr : ''
  if (platform === 'macos') {
    if (r.exitCode === 0) return /^dark$/i.test(out) ? 'dark' : null
    return /does not exist/i.test(err) ? 'light' : null
  }
  if (platform === 'windows' || platform === 'wsl') {
    if (r.exitCode !== 0) return null
    const m = /AppsUseLightTheme\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(out)
    if (m === null) return null
    return Number.parseInt(m[1], 16) === 0 ? 'dark' : 'light'
  }
  if (platform === 'linux') {
    if (r.exitCode !== 0) return null
    if (/prefer-dark/.test(out)) return 'dark'
    if (/prefer-light/.test(out)) return 'light'
    return null
  }
  return null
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

// Whether the first three signals say nothing, so the computer's appearance is worth reading.
export function needsSystem(s: LookSignals): boolean {
  return ownLook(s.own) === null && themeLook(s.theme) === null && colorFgBgLook(s.colorFgBg) === null
}

export function lookOf(s: LookSignals): Look {
  return ownLook(s.own) ?? themeLook(s.theme) ?? colorFgBgLook(s.colorFgBg) ?? s.system ?? 'dark'
}
