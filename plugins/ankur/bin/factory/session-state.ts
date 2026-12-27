// Whether another Claude Code session is still running, from the marker its hooks module keeps (hooks/gates-live.ts): refreshed on a
// timer while the session lives, marked `ended` when it closes, and left to age when the process is killed. Reads only.
// Never imports factory.ts, whose top-level await would make an import cycle.
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import { flat } from '../core.ts'
import { GATES_FRESH_MS, gatesMarkerPath, parseGatesMarker } from '../../hooks/gates-live.ts'
import type { GatesMarker } from '../../hooks/gates-live.ts'
import { safeName } from '../../hooks/session-dir.ts'

type Env = Record<string, string | undefined>

// live: refreshed lately. ended: the session closed. dead: the refreshes stopped long ago. quiet: they stopped a short while ago,
// so it may only be slow. unknown: no marker, so nothing can be said. Only ended and dead let another run clean up after it.
export type SessionState = 'live' | 'quiet' | 'ended' | 'dead' | 'unknown'

// A marker whose last write came from the timer proves the timer runs in that session, so its silence means more, sooner.
export const DEAD_AFTER_HEARTBEAT_MS = 5 * 60_000
export const DEAD_AFTER_MS = 30 * 60_000

// The session a command runs for: Claude Code's own id, else the session the ankur dir is named after.
export function ownerSession(dir: string, env: Env = process.env): string {
  const sid = env.CLAUDE_CODE_SESSION_ID
  return sid !== undefined && sid !== '' ? sid : flat(dir).replace(/\/+$/, '').split('/').pop() ?? ''
}

export function sessionMarker(sid: string, env: Env = process.env): GatesMarker | undefined {
  if (sid === '') return undefined
  let newest: GatesMarker | undefined
  const homes = new Set([env.HOME, env.USERPROFILE, os.homedir()].filter((h): h is string => typeof h === 'string' && h !== '').map(flat))
  for (const home of homes) {
    const p = gatesMarkerPath(home, sid)
    if (!existsSync(p)) continue
    try {
      const m = parseGatesMarker(readFileSync(p, 'utf8'))
      if (m === undefined || safeName(m.session) !== safeName(sid)) continue
      if (newest === undefined || Date.parse(m.ts) > Date.parse(newest.ts)) newest = m
    } catch {
      // unreadable: as if it were not there
    }
  }
  return newest
}

export function sessionState(sid: string, env: Env = process.env, now: number = Date.now()): SessionState {
  const m = sessionMarker(sid, env)
  if (m === undefined) return 'unknown'
  if (m.ended !== undefined) return 'ended'
  const age = now - Date.parse(m.ts)
  if (age <= GATES_FRESH_MS) return 'live'
  return age > (m.source === 'heartbeat' ? DEAD_AFTER_HEARTBEAT_MS : DEAD_AFTER_MS) ? 'dead' : 'quiet'
}
export const sessionGone = (s: SessionState): boolean => s === 'ended' || s === 'dead'

// Watches the session a background job works for. `check` returns true once the session is gone. An ended or dead reading has to
// hold for `need` checks in a row, so a machine that wakes from sleep gives the session time to refresh its marker, and only a session
// seen live by this watch is ever judged: with no marker, or hooks that are off, a job runs on as before.
export function sessionWatch(sid: string, need = 4, read: (sid: string) => SessionState = sessionState): () => boolean {
  let seen = false
  let gone = 0
  return () => {
    const s = read(sid)
    if (s === 'live') seen = true
    gone = seen && sessionGone(s) ? gone + 1 : 0
    return gone >= need
  }
}
