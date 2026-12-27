// The runtime gates-live check: whether ankur's hooks module is loaded, and its gates registered, in the Claude Code session
// that runs this command. `start` refuses when it is not, `doctor` and `run-status` report it. The rule and the marker's
// shape are in hooks/gates-live.ts, which the hooks module shares. Never imports factory.ts, whose top-level await would make an
// import cycle.
//
// The check applies only inside a Claude Code session: Claude Code sets CLAUDE_CODE_SESSION_ID in a Bash call's environment,
// and a subagent or a Workflow agent inherits it. A command run by hand in a terminal, by a script or by a test has no session
// id, so there are no hooks to ask about and nothing changes for it.
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import { flat, refuse } from '../core.ts'
import type { Obj } from '../core.ts'
import { readEnv } from '../names.ts'
import { GATES_OVERRIDE, gatesMarkerPath, gatesVerdict, parseGatesMarker } from '../../hooks/gates-live.ts'
import type { GatesMarker, GatesState } from '../../hooks/gates-live.ts'
import { PLUGIN } from './cli.ts'
import { appendDecision } from './log.ts'

type Env = Record<string, string | undefined>

export type GatesLive = {
  // false outside a Claude Code session: nothing to check
  applies: boolean
  live: boolean
  // true when the gates are not live and the client's override lets the command go on
  overridden: boolean
  state: GatesState | 'no-session'
  // the state in plain words
  why: string
  session: string | null
  // this plugin's version, '' when its manifest cannot be read
  version: string
  // the marker that was judged and the file it came from, when one was found
  marker?: GatesMarker
  path?: string
}

export const OVERRIDE_ENV = `ANKUR_${GATES_OVERRIDE}`
const overrideOn = (env: Env): boolean => /^(1|true|yes|on)$/i.test((readEnv(GATES_OVERRIDE, env) ?? '').trim())

// The version of the plugin this command belongs to, from its own manifest.
export function pluginVersion(plugin: string = PLUGIN): string {
  try {
    const v = JSON.parse(readFileSync(`${plugin}/.claude-plugin/plugin.json`, 'utf8').replace(/^\uFEFF/, '')).version
    return typeof v === 'string' ? v : ''
  } catch {
    return ''
  }
}

// A marker file's text. The hooks module rewrites the file whole and a read can land inside that write, so a text that does not
// parse is read again, twice, a moment later.
function readMarker(p: string): { marker: GatesMarker | undefined; unreadable: boolean } {
  let unreadable = false
  for (let i = 0; i < 3; i++) {
    let text: string
    try {
      text = readFileSync(p, 'utf8')
    } catch {
      return { marker: undefined, unreadable }
    }
    const marker = parseGatesMarker(text)
    if (marker !== undefined) return { marker, unreadable: false }
    unreadable = true
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60)
  }
  return { marker: undefined, unreadable }
}

// The homes the marker may sit under: the hooks module writes it under the home Claude Code's own process sees, which is the
// shell's HOME on macOS and Linux and the user profile on Windows, where a shell may also set a HOME of its own.
const homesOf = (env: Env): string[] => [...new Set([env.HOME, env.USERPROFILE, os.homedir()].filter((h): h is string => typeof h === 'string' && h !== '').map(flat))]

// The gate state of the session this command runs in. Reads only: the marker, this plugin's manifest and the environment.
export function gatesLive(env: Env = process.env, now: number = Date.now(), plugin: string = PLUGIN): GatesLive {
  const version = pluginVersion(plugin)
  const sid = env.CLAUDE_CODE_SESSION_ID
  if (sid === undefined || sid === '') {
    return { applies: false, live: false, overridden: false, state: 'no-session', why: 'this command is not running inside a Claude Code session (CLAUDE_CODE_SESSION_ID is not set), so there are no hooks to check', session: null, version }
  }
  let found: GatesLive | undefined
  for (const home of homesOf(env)) {
    const p = gatesMarkerPath(home, sid)
    if (!existsSync(p)) continue
    const { marker, unreadable } = readMarker(p)
    const v = gatesVerdict({ marker, unreadable, session: sid, version, now })
    const got: GatesLive = { applies: true, live: v.live, overridden: false, state: v.state, why: v.why, session: sid, version, ...(marker === undefined ? {} : { marker }), path: p }
    if (got.live) return got
    found ??= got
  }
  if (found === undefined) {
    const v = gatesVerdict({ marker: undefined, session: sid, version, now })
    found = { applies: true, live: false, overridden: false, state: v.state, why: v.why, session: sid, version }
  }
  return overrideOn(env) ? { ...found, overridden: true } : found
}

// What to do about gates that are not live, by state.
export function gatesFix(g: GatesLive): string {
  const restart = 'restart Claude Code (resuming the session is fine) so it loads the hooks afresh'
  const validate = `\`claude plugin validate ${PLUGIN}\` and the hooks lines of \`claude --debug\` say why a module does not load`
  if (g.state === 'other-version') return `Fix: update the plugin if an update is pending (claude plugin update ankur@ankur), then ${restart}.`
  if (g.state === 'stale' || g.state === 'future') return `Fix: run this command again by itself, as one Bash call (a command that waited behind a prompt or a long step reads a marker that aged meanwhile); if it is refused again, ${restart}, and ${validate}.`
  return `Fix: check that the ankur plugin is enabled in this session (/plugin) and that Claude Code is signed in, then ${restart}; ${validate}.`
}

// The words the override is offered in. Running with no gates is the client's decision, never the program manager's.
export const OVERRIDE_HELP = `To run without ankur's gates on purpose, the client sets ${OVERRIDE_ENV}=1 in the environment of the command. Only the client decides that: ask the client, never set it yourself. Each use is written to decisions.md.`

// The gate state as `doctor`, `run-status` and a refusal print it.
export function gatesReport(g: GatesLive): Obj {
  const state = !g.applies ? 'not-in-session' : g.live ? 'live' : g.overridden ? 'off-overridden' : 'off'
  const words = !g.applies
    ? `Gates: not checked, since ${g.why}.`
    : g.live
      ? `Gates: live (${g.why}).`
      : `Gates: OFF${g.overridden ? ` and ${OVERRIDE_ENV} is set, so commands go on without them` : ''}: ${g.why}. While they are off, calls ankur should refuse go through.`
  return {
    state, applies: g.applies, live: g.live, overridden: g.overridden, why: g.why, words, session: g.session, version: g.version,
    ...(g.marker === undefined ? {} : { marker: { version: g.marker.version, ts: g.marker.ts, source: g.marker.source, plugin: g.marker.plugin, gates: g.marker.gates.length } }),
    ...(g.applies && !g.live ? { fix: gatesFix(g), override: OVERRIDE_HELP } : {}),
  }
}

// The gate a command that starts crews passes first. Outside a session, or with live gates, it changes nothing. With gates that
// are not live it refuses (exit 1), saying what is wrong, how to fix it and how the client overrides it; with the override set it
// lets the command go on and writes one decision line per session to D/decisions.md. Returns the state, so the caller can warn.
export function requireGatesLive(dir: string, what: string, env: Env = process.env, now: number = Date.now()): GatesLive {
  const g = gatesLive(env, now)
  if (!g.applies || g.live) return g
  if (g.overridden) {
    try {
      const line = `gates off: ${what} went on under ${OVERRIDE_ENV} in session ${g.session}`
      const had = existsSync(`${dir}/decisions.md`) ? readFileSync(`${dir}/decisions.md`, 'utf8') : ''
      if (existsSync(dir) && !had.includes(line)) appendDecision(dir, `${line} | ankur's hooks are not live there (${g.state}), so no gate checks this session's calls; the override is the client's`)
    } catch {
      // a log that cannot be written never stops the command the client asked to run
    }
    return g
  }
  throw refuse({
    error: `${what} refused: ankur's gates are not live in this Claude Code session, so calls ankur should refuse would go through. ${g.why}. ${gatesFix(g)} ${OVERRIDE_HELP}`,
    gates: gatesReport(g),
  })
}

// The warning a command that went on under the override carries.
export const overrideWarning = (g: GatesLive): string => `ankur's gates are OFF in this session and ${OVERRIDE_ENV} is set, so this command went on without them: ${g.why}`
