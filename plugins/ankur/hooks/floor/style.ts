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
  // the dashboard's bars (merged, running, planned) and the rule that fills a section head
  barDone: '█',
  barRun: '▓',
  barTodo: '░',
  rule: '─',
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
  HEADER_MIN_TITLE: 12, // cells of title the pane header keeps when it drops the counts
  HEADER_COUNTS_MIN: 40, // below this many cells the header drops its counts
  // the dashboard: one fluid layout, no breakpoints
  GAP: 2, // cells between the columns of a line
  SECTION_MIN: 52, // the least width a section reads in; 04 and 05 sit side by side once two fit with SECTION_GAP between
  SECTION_GAP: 3,
  BAR_MIN: 8,
  BAR_MAX: 40,
  NOW_MIN: 24, // the least width of the crew table's "now" column; a narrower pane draws compact blocks instead
  TITLE_KEEP: 40, // cells of title the dashboard header keeps however little the counts leave it
  FRAME_PAD: 1, // the header frame's side padding
  FRAME_BORDER: 1, // the header frame's border, each side
  RULE_MIN: 3, // the least rule a section head keeps between its summary and its key
  DATE_COL_DASH: 14, // a decision's date column in 05
  STATE_COL: 7, // the widest state word of a crew: running, planned, dropped
  COUNT_COL_MIN: 2, // the least width of a count column in the crew table
} as const

// What the dashboard counts in rows besides the lines it draws. Every section is wrapped to its final lines at the width it is drawn in
// and the budget counts those lines, so the rows charged are the rows drawn.
export const ROWS = {
  BLANK: 1, // the blank line a head or the footer goes without when the pane is too short to hold it
  HEAD: 3, // a section head, the blank line before it, and the one line a section always draws (its items, or the line that counts them)
  FOOTER: 2, // a blank line and the keys
  ITEM_LEAST: 4, // the most rows a list's first item may take to be counted in the least a section needs: a taller item charges the "+N more" line alone
  TITLE_LINES: 2, // the most lines the header's goal title takes
  SHORT_FORM: 7, // the short form's rows: the goal line, the five heads and the footer; with one row fewer the goal shares the footer's line
} as const

// The crew the cost meter files spend under when no crew can be named.
export const UNATTRIBUTED_CREW = 'unattributed'

// The order the rows left after the reserved ones are shared in, and the order the minimum of each section is given in.
export const SHARE_ORDER = ['crews', 'move', 'spend', 'stages', 'decisions'] as const

// The sections in reading order, which is the order the short form draws their heads in.
export const SECTION_ORDER = ['stages', 'crews', 'spend', 'move', 'decisions'] as const

// A summary written more than this long before the crews' newest event reads as a stopped cost meter, not as current.
export const STALE_COST_MS = 30 * 60 * 1000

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
// The key of a crew's name Button on the Crews tab, which register.tsx scrolls to when the crew is expanded.
export const crewKey = (slug: string): string => `t${slug}`

// One table of hotkeys, by site. A test asserts no two Buttons drawn at once share a key.
export const HOTKEY = {
  tabs: { garden: 'h', crews: 'c', move: 'y', decisions: 'd', adrs: 'a', design: 'g' },
  crews: { done: 'f' },
  actions: { restart: 'r', successor: 's', replan: 'p', ask: 'k' },
  inbox: { approve: 'p', reject: 'r', own: 'w' },
  preview: { confirm: 'o', cancel: 'x' },
  design: { prev: 'b', next: 'n' },
  band: { floor: 'f' },
  // the dashboard: a digit per section, and the key that returns to it from a drill-down tab
  dashboard: { home: '0', sections: { stages: '1', crews: '2', spend: '3', move: '4', decisions: '5' } },
} as const

// One sideways scroll step of a diagram: half the body.
export const scrollStep = (bodyColumns: number): number => Math.max(1, Math.floor(bodyColumns / 2))
