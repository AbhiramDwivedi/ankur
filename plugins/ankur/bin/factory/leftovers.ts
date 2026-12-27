// What a killed session leaves behind in a repo's run dirs: the unattended flag, process groups still running its tests, and
// worktree folders. bin/queue.ts runs this for `factory unattended --on` (the start of --next) and `factory sweep`. Only a session
// known to be gone (session-state.ts) is cleaned up after. Never imports factory.ts, whose top-level await would make an import cycle.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import { flat, isObj, runDirOf } from '../core.ts'
import type { Obj } from '../core.ts'
import { groupAlive, killGroup } from '../../resources/index.ts'
import { appendEvent } from './log.ts'
import { sessionGone, sessionState } from './session-state.ts'
import type { SessionState } from './session-state.ts'
import { GROUPS, pidAlive, sleepSync } from './slot.ts'
import { sweepWorktrees } from './worktree-remove.ts'

const readObj = (p: string): Obj | undefined => {
  try {
    const v = JSON.parse(readFileSync(p, 'utf8'))
    return isObj(v) ? v : undefined
  } catch {
    return undefined
  }
}

// When a process started (epoch ms), or undefined when that cannot be read. A recorded pid can have been given to another program
// since, and a group is only ever stopped when its leader is the process that was recorded.
export function startedAt(pid: number, platform: NodeJS.Platform = process.platform): number | undefined {
  try {
    if (platform === 'linux') {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19])
      const boot = /^btime (\d+)/m.exec(readFileSync('/proc/stat', 'utf8'))
      return boot === null || !Number.isFinite(ticks) ? undefined : Number(boot[1]) * 1000 + ticks * 10
    }
    const r = platform === 'win32'
      ? spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).StartTime.ToUniversalTime().ToString('o')`], { encoding: 'utf8', timeout: 15000, windowsHide: true })
      : spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000, env: { ...process.env, LC_ALL: 'C' } })
    const t = Date.parse(String(r.stdout ?? '').trim())
    return Number.isFinite(t) ? t : undefined
  } catch {
    return undefined
  }
}

export type SweepSys = { platform?: NodeJS.Platform; state?: (sid: string) => SessionState; started?: typeof startedAt }

// Whether the group on record is still the one that was recorded.
function sameGroup(rec: Obj, sys: Required<SweepSys>): boolean {
  if (typeof rec.since !== 'number' || rec.since < Date.now() - os.uptime() * 1000) return false // recorded before the last boot
  // the wrapper that recorded it waits for it, so while the wrapper lives the group is its own
  if (rec.heavyPid !== rec.pgid && pidAlive(rec.heavyPid, sys.platform) && typeof rec.heavyPid === 'number') {
    const w = sys.started(rec.heavyPid, sys.platform)
    if (w !== undefined && w <= rec.since + 5000) return true
  }
  const t = sys.started(rec.pgid as number, sys.platform)
  // on POSIX a group outlives its leader, and its number is not given out again while a member lives
  if (t === undefined) return sys.platform !== 'win32' && !pidAlive(rec.pgid, sys.platform)
  return t <= rec.since + 5000
}

export function sweepLeftovers(repo: string, selfDir: string | undefined, over: SweepSys = {}): Obj {
  const sys: Required<SweepSys> = { platform: over.platform ?? process.platform, state: over.state ?? ((s) => sessionState(s)), started: over.started ?? startedAt }
  const states = new Map<string, SessionState>()
  const stateOf = (sid: string): SessionState => {
    const s = states.get(sid) ?? sys.state(sid)
    states.set(sid, s)
    return s
  }
  const flags: Obj[] = []
  const stopped: Obj[] = []
  const unsure: Obj[] = []
  const root = runDirOf(repo)
  let names: string[] = []
  try {
    names = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== 'shared').map((e) => e.name)
  } catch {
    // no run dir yet
  }
  for (const name of names) {
    const dir = `${flat(root)}/${name}`
    const file = `${dir}/unattended.json`
    if (existsSync(file)) {
      const cur = readObj(file) ?? {}
      const session = typeof cur.session === 'string' && cur.session !== '' ? cur.session : name
      const state = stateOf(session)
      if (sessionGone(state)) {
        rmSync(file, { force: true })
        appendEvent(dir, { event: 'unattended', crew: 'main', on: false, item: typeof cur.item === 'string' ? cur.item : null })
        flags.push({ dir, session, state, since: cur.since ?? null, item: cur.item ?? null })
      } else if (state !== 'live' && dir !== flat(selfDir ?? '')) unsure.push({ what: 'unattended flag', dir, session, state })
    }
    const gdir = GROUPS(dir)
    for (const g of existsSync(gdir) ? readdirSync(gdir) : []) {
      const rec = readObj(`${gdir}/${g}`)
      if (rec === undefined || !Number.isInteger(rec.pgid)) continue
      if (!groupAlive(rec.pgid, sys.platform)) {
        rmSync(`${gdir}/${g}`, { force: true })
        continue
      }
      const session = typeof rec.session === 'string' && rec.session !== '' ? rec.session : name
      const state = stateOf(session)
      if (state === 'live') continue
      const what = { pgid: rec.pgid, label: rec.label ?? null, session, state }
      if (!sessionGone(state) || !sameGroup(rec, sys)) {
        unsure.push({ what: 'process group', dir, ...what })
        continue
      }
      killGroup(rec.pgid, 'SIGTERM', sys.platform)
      for (let i = 0; i < 20 && groupAlive(rec.pgid, sys.platform); i++) sleepSync(100)
      if (groupAlive(rec.pgid, sys.platform)) killGroup(rec.pgid, 'SIGKILL', sys.platform)
      rmSync(`${gdir}/${g}`, { force: true })
      stopped.push(what)
    }
  }
  const w = sweepWorktrees(repo)
  return {
    ...(flags.length > 0 ? { clearedUnattended: flags } : {}),
    ...(stopped.length > 0 ? { stoppedGroups: stopped } : {}),
    ...(w.removed.length > 0 ? { removedWorktrees: w.removed } : {}),
    ...(w.left.length > 0 ? { lockedWorktrees: w.left } : {}),
    ...(w.halfRemoved.length > 0 ? { halfRemovedWorktrees: w.halfRemoved, halfRemovedNote: 'git no longer knows these folders and nothing shows they are empty of work: look, then delete them by hand' } : {}),
    ...(unsure.length > 0 ? { unsure, unsureNote: 'nothing shows whether these sessions are gone, so nothing of theirs was touched; a killed session counts as gone some minutes after its last sign of life' } : {}),
  }
}
