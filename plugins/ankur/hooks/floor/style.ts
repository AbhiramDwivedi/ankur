// Every glyph, theme colour key and width constant the floor draws with. Views hold no literal of these.
export const GLYPH = {
  merged: '✓',
  dropped: '✗',
  running: '●',
  planned: '○',
  stuck: '▲',
  need: '◆',
  ellipsis: '…',
  range: '–',
  arrow: '→',
} as const

// Engine ThemeKeys only.
export const TONE = {
  done: 'success',
  attention: 'warning',
  quiet: 'inactive',
  fail: 'error',
  border: 'subtle',
} as const

export const WIDTH = {
  BAND_MIN_GOAL: 12,
  BAND_SLACK: 2,
  BAND_MARK: 5,
  BAND_GAP: 2, // cells between the band's parts
  BAND_FALLBACK_COLUMNS: 120, // a terminal's width when the engine gives no bodyColumns; the mark comes off it
  KEY_PREFIX: 3, // a plain Button with a hotkey draws "f: " before its label
  SLUG_COL: 44,
  STATUS_COL: 9,
  AGENTS_COL: 6,
  DATE_COL: 14,
  ADR_STATUS_COL: 11,
  ADR_STATUS_PAD: 10,
  WIDE: 100,
  NARROW: 60,
  DECISIONS_MAX: 60,
  SLUG_SHARE: 0.35,
  SLUG_MIN: 12,
  GLYPH_COL: 2, // a crew row's glyph column
  GOAL_CLIP: 400,
  TITLE_MAX: 60, // the short title as the band and the pane header draw it
  TITLE_LOAD_MAX: 80, // the short title as the loader keeps it
  HEADER_MIN_TITLE: 12, // cells of title the pane header keeps when it drops the counts
  HEADER_COUNTS_MIN: 40, // below this many cells the header drops its counts
} as const

// Stage status to its tone; running has none and reads bold.
export const STATUS_TONE = { merged: TONE.done, running: undefined, planned: TONE.quiet, dropped: TONE.quiet, stuck: TONE.attention } as const

// A verdict word to its tone.
export const VERDICT_TONE = { PASS: TONE.done, FAIL: TONE.fail } as const

// Cells a crew row is indented under its stage heading.
export const CREW_INDENT = 2

// How far an expanded crew's lines are indented, in cells.
export const INDENT = 4

// The key of the open action preview's Box, which register.tsx scrolls into view.
export const PREVIEW_KEY = 'preview'

// One table of hotkeys, by site. A test asserts no two Buttons drawn at once share a key.
export const HOTKEY = {
  tabs: { crews: 'c', move: 'y', decisions: 'd', adrs: 'a', design: 'g' },
  crews: { done: 'f' },
  actions: { restart: 'r', successor: 's', replan: 'p', ask: 'k' },
  inbox: { approve: 'p', reject: 'r', own: 'w' },
  preview: { confirm: 'o', cancel: 'x' },
  design: { prev: 'b', next: 'n' },
  band: { floor: 'f' },
} as const

// One sideways scroll step of a diagram: half the body.
export const scrollStep = (bodyColumns: number): number => Math.max(1, Math.floor(bodyColumns / 2))
