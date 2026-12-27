// Whether ankur's gates are live in a Claude Code session. Pure, with no import but session-dir.ts, so the hooks module (which
// writes the marker) and the factory CLI (which reads it before it starts a crew) share one rule.
//
// A hook fails open: a handler that throws, or a module Claude Code refuses to load, leaves the call to go on as if ankur were not
// installed. That is right for one call and wrong for a run, where every gate can be off with nothing saying so. So the loaded
// module writes a marker for its session, `<home>/.claude/ankur/<session id>/gates.json`, from inside its own handlers: at the
// session's start and again before factory commands run. The factory CLI knows its session from CLAUDE_CODE_SESSION_ID and reads
// the marker back. No marker, a marker of another plugin version, a marker that stopped being refreshed, or one that lacks a
// gate: the gates are not live, and `start` refuses.
import { homeSessionDir } from './session-dir.ts'

export const GATES_FILE = 'gates.json'
export const gatesMarkerPath = (home: string, sessionId: string): string => `${homeSessionDir(home, sessionId)}/${GATES_FILE}`

// The loaded module rewrites the marker at most this often, however many calls pass through it.
export const GATES_STAMP_MS = 30_000
// A marker older than this is stale. The loaded module rewrites it every GATES_STAMP_MS on a timer and before each factory
// command, so the limit is that period plus room for one missed tick and the bounded write: a marker this old was left by a
// process that is gone or by hooks that no longer run (a reload that failed, a resumed session whose module was refused).
export const GATES_FRESH_MS = 90_000
// A marker dated later than now by more than this was not written by this machine's clock a moment ago: it does not count.
export const GATES_SKEW_MS = 5_000
// The environment variable, after `ANKUR_`, that lets a client run with the gates off on purpose.
export const GATES_OVERRIDE = 'ALLOW_NO_GATES'

// What each registration the gates need covers, in plain words. A marker that lacks one of these names is not live.
export const REQUIRED_GATES: Readonly<Record<string, string>> = {
  'tool.call': 'activity, refusal logging and the hand-back check on every tool call',
  'tool.call:Agent': 'the model, effort, plan and shell-rules checks on Agent calls',
  'tool.call:Workflow': 'the Workflow script gate',
  'tool.call:Bash': 'the push, detach, transcript, inbox and decision-log guards on Bash',
  'tool.call:SendMessage': 'the message log and the tag checks on SendMessage',
  'tool.call:Write': 'the main-thread edit gate and the decision-log guard on Write',
  'tool.call:Edit': 'the main-thread edit gate and the decision-log guard on Edit',
  'tool.call:MultiEdit': 'the main-thread edit gate on MultiEdit',
  'tool.call:NotebookEdit': 'the main-thread edit gate on NotebookEdit',
  'tool.call:AskUserQuestion': 'the unattended ask gate',
  'classic.SubagentStop': 'the stop gate and the report capture',
  'classic.SessionStart': 'the session notes and this marker',
}

// The names one `on(event, filter?, handler)` registration goes by: the event alone, or one `<event>:<tool>` per tool of its filter.
export function gateNames(event: unknown, filter: unknown): string[] {
  if (typeof event !== 'string' || event === '') return []
  const tool = typeof filter === 'object' && filter !== null && !Array.isArray(filter) ? (filter as { tool?: unknown }).tool : undefined
  const tools = typeof tool === 'string' ? [tool] : Array.isArray(tool) ? tool.filter((t): t is string => typeof t === 'string' && t !== '') : []
  return tools.length === 0 ? [event] : tools.map(t => `${event}:${t}`)
}

// `source` is the handler that wrote it (SessionStart:<source>, session.start, heartbeat or tool.call); `plugin` is the loaded
// plugin's dir. `ended` is set, to the time, on the marker a session's end leaves in place of its live one.
export type GatesMarker = { v: 1; session: string; version: string; plugin: string; gates: string[]; ts: string; source: string; ended?: string }

export function gatesMarker(a: { session: string; version: string; plugin: string; gates: Iterable<string>; now: number; source: string }): GatesMarker {
  return { v: 1, session: a.session, version: a.version, plugin: a.plugin, gates: [...new Set(a.gates)].sort(), ts: new Date(a.now).toISOString(), source: a.source }
}

// What a session's end writes over its marker: no version and no gate, and the time it ended.
export function endedMarker(a: { session: string; now: number }): GatesMarker {
  const ts = new Date(a.now).toISOString()
  return { v: 1, session: a.session, version: '', plugin: '', gates: [], ts, source: 'session.end', ended: ts }
}

// The marker in a gates.json text, or undefined when the text is not one.
export function parseGatesMarker(text: string): GatesMarker | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(text.startsWith('\uFEFF') ? text.slice(1) : text)
  } catch {
    return undefined
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  if (r.v !== 1 || typeof r.session !== 'string' || typeof r.version !== 'string' || typeof r.ts !== 'string' || !Array.isArray(r.gates)) return undefined
  if (!Number.isFinite(Date.parse(r.ts))) return undefined
  return {
    v: 1, session: r.session, version: r.version, plugin: typeof r.plugin === 'string' ? r.plugin : '',
    gates: r.gates.filter((g): g is string => typeof g === 'string'), ts: r.ts, source: typeof r.source === 'string' ? r.source : '',
    ...(typeof r.ended === 'string' ? { ended: r.ended } : {}),
  }
}

export type GatesState = 'live' | 'no-marker' | 'unreadable' | 'other-session' | 'ended' | 'other-version' | 'gates-missing' | 'stale' | 'future'
export type GatesVerdict = { live: boolean; state: GatesState; why: string }

// A span in plain words: seconds up to two minutes, then minutes.
const span = (ms: number): string => {
  const s = Math.round(Math.abs(ms) / 1000)
  return s < 120 ? `${s} second${s === 1 ? '' : 's'}` : `${Math.round(s / 60)} minutes`
}

// The one rule: a marker counts only when it names this session and this plugin version, was not left by a session's end,
// lists every required gate and was written in the last `freshMs` and not after now. `marker` undefined is no marker; `unreadable` says a file was there and did not parse.
export function gatesVerdict(a: { marker: GatesMarker | undefined; unreadable?: boolean; session: string; version: string; now: number; freshMs?: number }): GatesVerdict {
  const off = (state: GatesState, why: string): GatesVerdict => ({ live: false, state, why })
  const m = a.marker
  if (m === undefined) {
    return a.unreadable === true
      ? off('unreadable', 'the gates marker of this session is there but is not a marker, so nothing shows the hooks module is loaded')
      : off('no-marker', 'the hooks module wrote no marker for this session: Claude Code did not load ankur\'s hooks here (the plugin is disabled, Claude Code refused the module, or this kind of session loads no plugin hooks)')
  }
  if (m.session !== a.session) return off('other-session', `the gates marker names session ${m.session}, not this one`)
  if (m.ended !== undefined) return off('ended', `the session ended at ${m.ended} and no hooks have written its gates marker since: the process that runs it now did not load ankur's hooks`)
  if (m.version !== a.version) {
    return off('other-version', `the hooks loaded in this session are ankur ${m.version === '' ? '(version unknown)' : m.version}, but this command is ankur ${a.version === '' ? '(version unknown)' : a.version}: the session runs a stale or different copy of the plugin's hooks`)
  }
  const missing = Object.keys(REQUIRED_GATES).filter(g => !m.gates.includes(g))
  if (missing.length > 0) return off('gates-missing', `the loaded hooks module did not register ${missing.join(', ')}`)
  const age = a.now - Date.parse(m.ts)
  const fresh = a.freshMs ?? GATES_FRESH_MS
  // a time that does not parse is no proof of anything recent
  if (!Number.isFinite(age)) return off('stale', `the gates marker carries no readable time (${m.ts}), so nothing shows ankur's hooks ran here lately`)
  if (age < -GATES_SKEW_MS) return off('future', `the gates marker is dated ${span(age)} after now (${m.ts}), so live hooks did not write it a moment ago`)
  if (age > fresh) {
    return off('stale', `the gates marker was last refreshed ${span(age)} ago (${m.ts}); live hooks refresh it every ${span(GATES_STAMP_MS)} and before every factory command, so ankur's hooks are not running in this session now`)
  }
  return { live: true, state: 'live', why: `ankur ${m.version} hooks are loaded in this session with ${m.gates.length} registrations, last seen ${age < 0 ? 'just now' : `${span(age)} ago`}` }
}
