// The project's own worktree setup, run on a worktree Ankur makes itself: a crew worktree (factory start) and a member checkout of a
// crew in another repo (factory member-checkout). The script and its contract are the worktrees plugin's ("The `.claude/worktree-setup`
// contract" in its README): `.claude/worktree-setup.sh` (`.ps1` on Windows) in the repo, run once right after the worktree is made,
// with the worktree as its cwd and WORKTREE_PATH, WORKTREE_NAME, WORKTREE_SLOT, PORT_BASE, REPO_ROOT and WORKTREE_PIDFILE set. The slot
// is drawn from that plugin's table, `<git common dir>/claude-worktrees/slots.json`, under its lock directory `slots.lock`, so a crew
// and an agent the worktrees plugin isolates never get the same ports. That lock is a bare mkdir, the worktrees plugin's protocol,
// not bin/lock.ts's: only the plugin and this module take it, each for one read-modify-write of slots.json.
// Node built-ins and leaves only; never imports factory.ts, whose top-level await would make an import cycle.
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { commonDir, flat, isObj } from './core.ts'
import type { Obj } from './core.ts'
import { writeJsonAtomic } from './lock.ts'

// The worktrees plugin's own values: its setup timeout, its stale-lock age, its default portBase and its last slot.
export const SETUP_TIMEOUT_MS = 600_000
export const SLOTS_LOCK_STALE_MS = 10_000
export const PORT_BASE = 4000
export const MAX_SLOT = 99
// How much of the script's output (stderr and stdout, in the order written) a refusal carries.
export const OUTPUT_TAIL_CHARS = 4000

const sleepSync = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

// The script's path relative to the repo: .ps1 on Windows, .sh elsewhere.
export const setupScriptName = (platform: NodeJS.Platform = process.platform): string => `.claude/worktree-setup.${platform === 'win32' ? 'ps1' : 'sh'}`

// The repo's setup script for this platform, or undefined when it has none.
export function setupScriptOf(repo: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const p = `${flat(repo)}/${setupScriptName(platform)}`
  return existsSync(p) ? p : undefined
}

// The commands that run the script, tried in order until one starts: bash elsewhere; pwsh, then Windows PowerShell, on Windows.
export function setupArgvs(script: string, platform: NodeJS.Platform = process.platform): string[][] {
  if (platform !== 'win32') return [['bash', script]]
  const ps = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script]
  return [['pwsh', ...ps], ['powershell.exe', ...ps]]
}

// A slot table path as the worktrees plugin compares it: forward slashes, no trailing slash, lower case on Windows.
export const slotKey = (p: string, platform: NodeJS.Platform = process.platform): string => {
  const s = flat(p).replace(/\/+$/, '')
  return platform === 'win32' ? s.toLowerCase() : s
}
export const slotsFileOf = (common: string): string => `${flat(common)}/claude-worktrees/slots.json`
const slotsLockOf = (common: string): string => `${flat(common)}/claude-worktrees/slots.lock`
const isPlain = (v: unknown): v is Obj => isObj(v)

// slots.json as the worktrees plugin reads it (its loadState): a missing file is an empty table; text that does not parse, that is not
// an object, or that holds `slots` or `active` as anything but an object (or an `active` entry without a path and time) is unreadable,
// and an unreadable file is never written.
export function readSlots(file: string): { raw: Obj } | { why: string } {
  if (!existsSync(file)) return { raw: {} }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return { why: `${file} does not parse` }
  }
  if (!isPlain(raw)) return { why: `${file} is not a JSON object` }
  if ('slots' in raw && !isPlain(raw.slots)) return { why: `${file} holds slots that are not an object` }
  if ('active' in raw && !isPlain(raw.active)) return { why: `${file} holds active entries that are not an object` }
  if (isPlain(raw.active) && Object.values(raw.active).some((e) => !isPlain(e) || typeof e.path !== 'string' || !Number.isFinite(e.at))) return { why: `${file} holds a malformed active entry` }
  return { raw }
}

// A worktree path with its links resolved (a macOS /var is /private/var), as git and the worktrees plugin spell it; once the folder
// is gone, its parent's real path and its name.
export function canonPath(p: string): string {
  try {
    return flat(realpathSync.native(p))
  } catch {
    try {
      return `${flat(realpathSync.native(path.dirname(p)))}/${path.basename(p)}`
    } catch {
      return flat(p)
    }
  }
}

// The slot number the table gives the path, if any, under either spelling of the path.
export function slotIn(raw: Obj, wt: string, platform: NodeJS.Platform = process.platform): number | undefined {
  const keys = new Set([slotKey(wt, platform), slotKey(canonPath(wt), platform)])
  const hit = Object.entries(isPlain(raw.slots) ? raw.slots : {}).find(([, s]) => isPlain(s) && typeof s.path === 'string' && keys.has(slotKey(s.path, platform)))
  return hit === undefined ? undefined : Number(hit[0])
}

export type SlotOpts = { platform?: NodeJS.Platform; waitMs?: number; now?: () => number }

// One read-modify-write of slots.json under the lock directory: fn gets the file's object and returns the object to write (or
// undefined to write nothing) and a value. Every key fn does not change is kept. A lock older than SLOTS_LOCK_STALE_MS is broken.
export function withSlots<T>(common: string, fn: (raw: Obj) => { raw?: Obj; value: T }, o: SlotOpts = {}): { value: T } | { why: string } {
  const file = slotsFileOf(common)
  const lock = slotsLockOf(common)
  const now = o.now ?? Date.now
  const until = now() + (o.waitMs ?? 20_000)
  try {
    mkdirSync(path.dirname(lock), { recursive: true })
  } catch (e) {
    return { why: `cannot make ${path.dirname(lock)}: ${(e as Error).message}` }
  }
  for (;;) {
    try {
      mkdirSync(lock)
      break
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return { why: `cannot take ${lock}: ${(e as Error).message}` }
    }
    try {
      if (now() - statSync(lock).mtimeMs > SLOTS_LOCK_STALE_MS) {
        rmdirSync(lock)
        continue
      }
    } catch {
      continue // gone between the mkdir and the stat: try again at once
    }
    if (now() > until) return { why: `${lock} stayed taken` }
    sleepSync(100)
  }
  try {
    const read = readSlots(file)
    if ('why' in read) return { why: `${read.why}; it is left as is: repair it, or delete it once no agents are running` }
    const out = fn(read.raw)
    if (out.raw !== undefined) writeJsonAtomic(file, out.raw)
    return { value: out.value }
  } catch (e) {
    return { why: `cannot update ${file}: ${(e as Error).message}` }
  } finally {
    try {
      rmdirSync(lock)
    } catch {
      // a breaker took it as stale; nothing of ours is left
    }
  }
}

// The worktree's slot: the one it holds, else the lowest free from 1, recorded as {path, name, at} like the worktrees plugin's own.
export function claimSlot(common: string, wt: string, name: string, o: SlotOpts = {}): { slot: number } | { why: string } {
  const at = (o.now ?? Date.now)()
  const r = withSlots<number | undefined>(common, (raw) => {
    const held = slotIn(raw, wt, o.platform)
    if (held !== undefined) return { value: held }
    const slots: Obj = isPlain(raw.slots) ? { ...raw.slots } : {}
    let slot = 1
    while (slots[String(slot)] !== undefined) slot++
    if (slot > MAX_SLOT) return { value: undefined }
    slots[String(slot)] = { path: canonPath(wt), name, at }
    return { raw: { ...raw, slots, ...(isPlain(raw.active) ? {} : { active: {} }) }, value: slot }
  }, o)
  if ('why' in r) return r
  return r.value === undefined ? { why: `all ${MAX_SLOT} worktree slots in ${slotsFileOf(common)} are taken` } : { slot: r.value }
}

// Frees the worktree's slot once Ankur has removed it: the worktrees plugin frees a slot only for a worktree it saw removed, or on
// /tidy, so a crew worktree Ankur retires would hold its slot until then. The pids its setup recorded under `spawned` stay, so /tidy
// still names them as left running. Best effort: an unreadable table or a busy lock leaves the slot for /tidy.
export function releaseSlot(repo: string, wt: string, platform: NodeJS.Platform = process.platform): void {
  try {
    const common = commonDir(repo)
    const read = readSlots(slotsFileOf(common))
    if ('why' in read || slotIn(read.raw, wt, platform) === undefined) return
    withSlots(common, (raw) => {
      const n = slotIn(raw, wt, platform)
      if (n === undefined || !isPlain(raw.slots)) return { value: undefined }
      const slots = { ...raw.slots }
      delete slots[String(n)]
      return { raw: { ...raw, slots }, value: undefined }
    }, { platform, waitMs: 2_000 })
  } catch {
    // no git, or no table: nothing to free
  }
}

// The pids a setup script named in its WORKTREE_PIDFILE, one a line, as the worktrees plugin reads them.
export function parsePidFile(text: string): number[] {
  const out: number[] = []
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim()
    if (!/^\d+$/.test(t)) continue
    const n = Number(t)
    if (Number.isInteger(n) && n > 4 && n < 2 ** 31 && !out.includes(n)) out.push(n)
  }
  return out
}

export type SetupRun = { script: string; ok: boolean; exit: number | null; why?: string; output: string; log: string; slot?: number; portBase?: number; pids: number[] }

// The last OUTPUT_TAIL_CHARS of the script's output file.
function tailOf(file: string): string {
  try {
    const text = readFileSync(file, 'utf8')
    return text.length > OUTPUT_TAIL_CHARS ? text.slice(-OUTPUT_TAIL_CHARS) : text
  } catch {
    return ''
  }
}

// Runs the repo's setup script on worktree `wt` (made from `repo`) once, as the worktrees plugin does; undefined when the repo has no
// script for this platform, so nothing changes for it. The output goes to `log`, never to a pipe: a server the script leaves running
// in the background would hold a pipe open and keep this call waiting. The pids the script names in WORKTREE_PIDFILE are recorded in
// slots.json under `spawned`, as the worktrees plugin records them, and the pid file is removed. Ankur stops none of them.
export function runWorktreeSetup(o: { repo: string; wt: string; name: string; log: string; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; timeoutMs?: number; now?: () => number }): SetupRun | undefined {
  const platform = o.platform ?? process.platform
  const script = setupScriptOf(o.repo, platform)
  if (script === undefined) return undefined
  const now = o.now ?? Date.now
  const fail = (why: string, extra: Partial<SetupRun> = {}): SetupRun => ({ script, ok: false, exit: null, why, output: tailOf(o.log), log: o.log, pids: [], ...extra })
  mkdirSync(path.dirname(o.log), { recursive: true })
  writeFileSync(o.log, '')
  let common: string
  try {
    common = commonDir(o.repo)
  } catch (e) {
    return fail(`cannot read the git common dir of ${o.repo}: ${(e as Error).message}`)
  }
  const claimed = claimSlot(common, o.wt, o.name, { platform, now })
  if ('why' in claimed) return fail(`no port slot: ${claimed.why}`)
  const slot = claimed.slot
  const portBase = PORT_BASE + slot * 10
  const pidFile = `${flat(common)}/claude-worktrees/setup-${slot}.pids`
  try {
    writeFileSync(pidFile, '')
  } catch {
    // only read back; a script that cannot write it leaves nothing recorded
  }
  const mainRoot = flat(common).endsWith('/.git') ? flat(common).slice(0, -'/.git'.length) : flat(o.repo)
  const env = { ...(o.env ?? process.env), WORKTREE_PATH: flat(o.wt), WORKTREE_NAME: o.name, WORKTREE_SLOT: String(slot), PORT_BASE: String(portBase), REPO_ROOT: mainRoot, WORKTREE_PIDFILE: pidFile }
  let exit: number | null = null
  let why: string | undefined = 'no shell started'
  for (const argv of setupArgvs(script, platform)) {
    const fd = openSync(o.log, 'a')
    let r: ReturnType<typeof spawnSync>
    try {
      r = spawnSync(argv[0] as string, argv.slice(1), { cwd: o.wt, env, stdio: ['ignore', fd, fd], timeout: o.timeoutMs ?? SETUP_TIMEOUT_MS, windowsHide: true })
    } finally {
      closeSync(fd)
    }
    const err = r.error as NodeJS.ErrnoException | undefined
    if (err?.code === 'ENOENT') {
      why = `${argv[0]} not found`
      continue
    }
    if (err?.code === 'ETIMEDOUT') why = `timed out after ${Math.round((o.timeoutMs ?? SETUP_TIMEOUT_MS) / 1000)} s`
    else if (err !== undefined) why = `${argv[0]} failed to start: ${err.message}`
    else if (r.status === null) why = `killed by ${r.signal ?? 'a signal'}`
    else why = undefined
    exit = r.status
    break
  }
  let pids: number[] = []
  try {
    if (existsSync(pidFile)) pids = parsePidFile(readFileSync(pidFile, 'utf8'))
    unlinkSync(pidFile)
  } catch {
    // nothing recorded
  }
  if (pids.length > 0) {
    const key = slotKey(canonPath(o.wt), platform)
    const at = now()
    withSlots(common, (raw) => {
      const spawned: Obj = isPlain(raw.spawned) ? { ...raw.spawned } : {}
      const had: number[] = isPlain(spawned[key]) && Array.isArray(spawned[key].pids) ? spawned[key].pids.filter((n: unknown) => typeof n === 'number') : []
      spawned[key] = { path: canonPath(o.wt), pids: [...had, ...pids.filter((p) => !had.includes(p))], at }
      return { raw: { ...raw, spawned }, value: undefined }
    }, { platform, now })
  }
  const ok = why === undefined && exit === 0
  return { script, ok, exit, ...(why !== undefined ? { why } : {}), output: tailOf(o.log), log: o.log, slot, portBase, pids }
}

// One line on a setup that failed, for a refusal: the script, the worktree, the exit or why it did not run, and where the full output is.
export function setupFailure(r: SetupRun, wt: string): string {
  const how = r.exit !== null ? `exit ${r.exit}` : (r.why ?? 'it did not run')
  return `the project's worktree setup ${path.basename(r.script)} failed in ${flat(wt)} (${how}${r.exit !== null && r.why !== undefined ? `, ${r.why}` : ''}); full output in ${flat(r.log)}`
}
