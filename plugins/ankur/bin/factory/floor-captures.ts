// floor-captures: starts a fresh `claude` with a crew worktree's plugin in a tmux session named after the crew slug, opens
// `/floor <run dir>` and captures the screen at 80x24, 120x40 and 200x50 (docked), then inline at 120x40 and 200x50 (CLAUDE_CODE_NO_FLICKER=0) and
// as a finished run's session at 120x40, into <ankur dir>/captures/<slug>/. The record it writes last is what
// the land and finish gates read; they require only the docked three. The driving helpers are shared with checks/real-cli-floor-screens.e2e.ts. Never imports factory.ts.
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { flat, need, refuse } from '../core.ts'
import { writeJsonAtomic } from '../lock.ts'
import type { Flags, Obj } from '../core.ts'
import { crewWorktree, dirOf, repoOf, run } from './cli.ts'

export const CAPTURES: { width: string; cols: number; rows: number }[] = [
  { width: '80x24', cols: 80, rows: 24 },
  { width: '120', cols: 120, rows: 40 },
  { width: '200', cols: 200, rows: 50 },
]

export const hasTmux = (): boolean => {
  const r = spawnSync('tmux', ['-V'], { windowsHide: true, encoding: 'utf8' })
  return r.error === undefined && r.status === 0
}
// ANKUR_TMUX_SOCKET names a private tmux server (tmux -L), so a test never touches the client's own sessions
export const tmux = (args: string[]): { out: string; ok: boolean } => {
  const sock = process.env.ANKUR_TMUX_SOCKET
  const r = spawnSync('tmux', sock === undefined || sock === '' ? args : ['-L', sock, ...args], { windowsHide: true, encoding: 'utf8' })
  return { out: r.stdout ?? '', ok: r.status === 0 }
}
// tmux matches a bare -t name by prefix, so slug `floor` would hit `ankur-floor-floor-data`: `=name:` is the exact-match target
export const exact = (session: string): string => `=${session}:`
export const killSession = (session: string): boolean => tmux(['kill-session', '-t', exact(session)]).ok
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
export const capture = (s: string): string => tmux(['capture-pane', '-e', '-p', '-t', exact(s)]).out
export const plain = (s: string): string => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
export const waitFor = async (s: string, re: RegExp, ms: number): Promise<boolean> => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (re.test(plain(capture(s)))) return true
    await sleep(250)
  }
  return false
}

/** The main-screen switch: with it in the tmux session env the pane sits inline above the prompt, whatever the client's `"tui": "fullscreen"` says. */
export const MAIN_SCREEN_ENV = 'CLAUDE_CODE_NO_FLICKER=0'

export type Pass = { file: string; width: string; cols: number; rows: number; layout: 'docked' | 'inline' | 'session' }
/** Every capture, the three docked first; only the docked three are required by the land and finish gate. */
export const PASSES: Pass[] = [
  ...CAPTURES.map((c) => ({ file: `${c.width}.txt`, width: c.width, cols: c.cols, rows: c.rows, layout: 'docked' as const })),
  { file: 'inline-120.txt', width: 'inline-120', cols: 120, rows: 40, layout: 'inline' },
  { file: 'inline-200.txt', width: 'inline-200', cols: 200, rows: 50, layout: 'inline' },
  { file: 'session-120.txt', width: 'session-120', cols: 120, rows: 40, layout: 'session' },
]

/** The record the land and finish gates read: the docked widths as before, plus each capture's file, width and layout. */
export function captureRecord(a: { slug: string; head: string; runDir: string; passes: Pass[]; ts: string; skipped?: string[]; timings?: Record<string, Record<string, number>> }): Obj {
  return {
    ...(a.timings !== undefined ? { timings: a.timings } : {}),
    ...(a.skipped !== undefined && a.skipped.length > 0 ? { skipped: a.skipped } : {}),
    slug: a.slug,
    head: a.head,
    runDir: a.runDir,
    widths: a.passes.filter((p) => p.layout === 'docked').map((p) => p.width),
    captures: a.passes.map((p) => ({ file: p.file, width: p.width, layout: p.layout })),
    ts: a.ts,
  }
}

/** The argv after `claude`: a fresh session, so the plugin dir only (the main-screen switch is an env var, see MAIN_SCREEN_ENV). */
export function claudeArgs(pluginDir: string, o: { mainScreen?: boolean; cheap?: boolean } = {}): string[] {
  // `cheap`: the session pass only needs one trivial reply, so it runs on the smallest model at the lowest effort (both flags are in `claude --help`)
  return ['--plugin-dir', pluginDir, ...(o.cheap === true ? ['--model', 'haiku', '--effort', 'low'] : [])]
}

const gitIn = (cwd: string, args: string[]): string => {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], { cwd, encoding: 'utf8', windowsHide: true })
  return r.status === 0 ? (r.stdout ?? '').trim() : ''
}
const ankurRoot = (cwd: string): string => path.join(gitIn(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'ankur')

/** A scratch git repo under `root` whose .git/ankur/<liveId>/ holds `runDir` as the live run: copied, with a fresh events.jsonl time. */
export async function sessionPass(runDir: string, root: string): Promise<{ cwd: string; liveId: string }> {
  const cwd = path.join(root, 'session-repo')
  mkdirSync(cwd, { recursive: true })
  gitIn(cwd, ['init', '-q'])
  const liveId = 'live-run'
  const live = path.join(ankurRoot(cwd), liveId)
  cpSync(runDir, live, { recursive: true })
  const ev = path.join(live, 'events.jsonl')
  if (!existsSync(ev)) writeFileSync(ev, '')
  const now = new Date()
  utimesSync(ev, now, now)
  return { cwd, liveId }
}

/** Finds the ankur dir the fresh session created beside the live run and writes a finished run into it. */
export async function finishSession(cwd: string, liveId: string, waitMs = 0): Promise<{ sessionId: string }> {
  const root = ankurRoot(cwd)
  const find = () => {
    const dirs = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== liveId && e.name !== 'shared')
    return dirs.map((e) => ({ id: e.name, ms: statSync(path.join(root, e.name)).mtimeMs })).sort((a, b) => b.ms - a.ms)[0]
  }
  // a fresh session makes its ankur dir only after its first prompt, so wait (bounded) for it to appear
  const end = Date.now() + waitMs
  let newest = find()
  while (newest === undefined && Date.now() < end) {
    await sleep(500)
    newest = find()
  }
  if (newest === undefined) throw refuse({ ok: false, error: 'the new session made no ankur dir beside the live run' })
  const own = path.join(root, newest.id)
  const at = new Date().toISOString()
  const crew = (slug: string) => ({ slug, stage: 0, verdict: 'extend', status: 'merged', goal: null, owns: [], members: [], estAgents: 1, stuck: null, qc: null })
  writeJsonAtomic(path.join(own, 'plan.json'), { v: 4, goal: 'A finished fixture run', approvedAt: at, crews: [crew('first'), crew('second')] })
  const ev = path.join(own, 'events.jsonl')
  if (!existsSync(ev)) writeFileSync(ev, `${JSON.stringify({ ts: at, kind: 'start' })}\n`)
  return { sessionId: newest.id }
}

/** Starts claude with `pluginDir` in tmux session `session` of the given size, answers the trust prompt and returns once the prompt is up. */
export async function startClaude(session: string, cols: number, rows: number, cwd: string, pluginDir: string, mainScreen = false, cheap = false): Promise<boolean> {
  killSession(session)
  const argv = ['new-session', '-d', '-s', session, '-x', String(cols), '-y', String(rows), '-c', cwd, ...(mainScreen ? ['env', MAIN_SCREEN_ENV] : []), 'claude', ...claudeArgs(pluginDir, { mainScreen, cheap })]
  if (!tmux(argv).ok) return false
  // a fresh dir asks to trust it, and its default answer is "No, exit": pick "Yes, I trust this folder"
  await waitFor(session, /Yes, I trust this folder|auto mode on|shift\+tab/, 30000)
  if (/Yes, I trust this folder/.test(plain(capture(session)))) {
    await settle(session, 400, 5000)
    tmux(['send-keys', '-t', exact(session), 'Down'])
    await settle(session, 300, 3000)
    tmux(['send-keys', '-t', exact(session), 'Enter'])
  }
  // ready is a pane that shows the prompt box's hint line and has stopped changing, not a fixed sleep
  await waitFor(session, /shift\+tab|auto mode on/, 60000)
  await settle(session, 1200, 20000)
  return true
}

/** Waits until the pane has not changed for `quietMs` (or `maxMs` passed): the screen is drawn. */
export async function settle(s: string, quietMs: number, maxMs: number): Promise<void> {
  const end = Date.now() + maxMs
  let last = plain(capture(s))
  let since = Date.now()
  while (Date.now() < end && Date.now() - since < quietMs) {
    await sleep(200)
    const now = plain(capture(s))
    if (now !== last) {
      last = now
      since = Date.now()
    }
  }
}

/** The busy marker Claude Code shows on its spinner line while a reply is being produced. */
export const BUSY = /esc to interrupt/
/** True once the pane shows a reply line (`●`) after the typed prompt line and no busy marker: the reply has finished. */
export const replyDone = (pane: string, prompt: string): boolean => {
  const lines = pane.split('\n')
  const at = lines.findIndex((l) => l.includes(prompt))
  if (at < 0) return false
  return lines.slice(at + 1).some((l) => /^\s*●/.test(l)) && !BUSY.test(pane)
}
/** Why the reply is not done: the failed condition and the last pane lines, or '' when it is done. */
export const replyWhy = (pane: string, prompt: string): string => {
  const lines = pane.split('\n')
  const at = lines.findIndex((l) => l.includes(prompt))
  const why = at < 0 ? 'the typed prompt line is not on the pane' : !lines.slice(at + 1).some((l) => /^\s*●/.test(l)) ? 'no reply line (●) after the prompt line' : BUSY.test(pane) ? 'the busy marker is still on the pane' : ''
  return why === '' ? '' : `${why}; last pane lines: ${JSON.stringify(lines.filter((l) => l.trim() !== '').slice(-6))}`
}
/** Waits for the first reply to finish; returns '' when it did, else why it had not within `ms`. */
export const waitReplyDone = async (s: string, prompt: string, ms: number): Promise<string> => {
  const end = Date.now() + ms
  let why = ''
  while (Date.now() < end) {
    why = replyWhy(plain(capture(s)), prompt)
    if (why === '') return ''
    await sleep(500)
  }
  return `after ${ms} ms: ${why}`
}

/** A pass of any layout whose capture holds no pane close mark never showed the floor frame: the skip line `<file>: <why>`, else undefined. */
export function passOutcome(pass: Pass, shot: string): string | undefined {
  return plain(shot).includes('✕') ? undefined : `${pass.file}: the floor frame (close mark) never showed in the capture`
}

/** The socket name family of the private tmux server a run starts: `ankur-fc-<pid of the run>`. */
export const SOCKET_PREFIX = 'ankur-fc-'
/** Kills the tmux server of an earlier run of this command whose process is gone; only `ankur-fc-<pid>` names with a dead pid, never a pattern across the host. */
export function sweepStaleSockets(): number {
  if (process.platform === 'win32') return 0
  const dir = path.join(process.env.TMUX_TMPDIR ?? '/tmp', `tmux-${process.getuid?.() ?? 0}`)
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return 0
  }
  let n = 0
  for (const name of names) {
    const m = /^ankur-fc-(\d+)$/.exec(name)
    if (m === null) continue
    const pid = Number(m[1])
    let alive = true
    try {
      process.kill(pid, 0)
    } catch (e) {
      alive = (e as NodeJS.ErrnoException).code === 'EPERM'
    }
    if (alive) continue
    spawnSync('tmux', ['-L', name, 'kill-server'], { windowsHide: true })
    rmSync(path.join(dir, name), { force: true })
    n++
  }
  return n
}

/** Types a slash command line into the session and waits for the floor pane's title or its close mark. */
export async function openFloor(session: string, args: string): Promise<void> {
  tmux(['send-keys', '-t', exact(session), '-l', args === '' ? '/floor' : `/floor ${args}`])
  await settle(session, 400, 5000)
  // the Enter can be swallowed (the pane then still shows the typed `/floor` line in the prompt box): send it again until the frame shows
  let tries = 0
  const end = Date.now() + 40000
  let pressed = 0
  while (Date.now() < end) {
    const pane = plain(capture(session))
    if (/Factory floor|✕/.test(pane)) break
    // one Enter; one more only if the frame has not shown 20 s later (the floor itself takes several seconds to draw, so a short retry would only press Enter on an empty prompt)
    if (tries === 0 || (tries === 1 && Date.now() - pressed > 20000)) {
      tries++
      pressed = Date.now()
      tmux(['send-keys', '-t', exact(session), 'Enter'])
    }
    await sleep(250)
  }
  lastFloorTries = tries
  await settle(session, 800, 5000)
}
/** Enter presses the last `openFloor` needed before the frame showed: 1 is the normal case. */
export let lastFloorTries = 0

export async function cmdFloorCaptures(f: Flags): Promise<Obj> {
  const slug = need(f, 'slug')
  if (!/^[A-Za-z0-9._-]+$/.test(slug)) throw refuse({ ok: false, error: `slug ${slug} holds a character outside [A-Za-z0-9._-]` })
  if (!hasTmux()) throw refuse({ ok: false, error: 'floor-captures needs tmux on PATH and found none; run it on a host with tmux (Linux, macOS or WSL), or have the PM capture the floor there' })
  const dir = dirOf(f)
  const repo = repoOf(f)
  const wt = crewWorktree(repo, slug)
  const head = run(wt, ['rev-parse', 'HEAD']).out
  if (head === '') throw refuse({ ok: false, error: `no crew worktree at ${flat(wt)}` })
  const plugin = path.join(wt, 'plugins', 'ankur')
  const out = path.join(dir, 'captures', slug)
  mkdirSync(out, { recursive: true })
  const session = `ankur-floor-${slug}`
  const shots: Record<string, string> = {}
  const skipped: string[] = []
  let failed = false
  const timings: Record<string, Record<string, number>> = {}
  // a killed run must not leave its tmux session (and the claude in it) behind: tmux daemonizes, so the process tree kill does not reach it
  // a private tmux server per run (unless the caller named one): the run kills it on every way out, and sweeps the dead ones its earlier runs left
  sweepStaleSockets()
  const ownSock = process.env.ANKUR_TMUX_SOCKET === undefined || process.env.ANKUR_TMUX_SOCKET === ''
  if (ownSock) process.env.ANKUR_TMUX_SOCKET = `${SOCKET_PREFIX}${process.pid}`
  const stop = () => {
    killSession(session)
    if (ownSock) tmux(['kill-server'])
  }
  const onSignal = () => {
    stop()
    process.exit(130)
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  const onExit = () => void stop()
  process.once('exit', onExit)
  const unhook = () => {
    stop()
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    process.off('exit', onExit)
    if (ownSock) delete process.env.ANKUR_TMUX_SOCKET
  }
  for (const c of PASSES) {
    const cwd = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), 'ankur-floor-cwd-')))
    try {
      let at = cwd
      let live = ''
      const ph: Record<string, number> = {}
      timings[c.file] = ph
      let t = Date.now()
      const lap = (k: string) => {
        ph[k] = Date.now() - t
        t = Date.now()
      }
      if (c.layout === 'session') ({ cwd: at, liveId: live } = await sessionPass(dir, cwd))
      if (!(await startClaude(session, c.cols, c.rows, at, plugin, c.layout !== 'docked', c.layout === 'session'))) throw refuse({ ok: false, error: 'tmux could not start the session' })
      lap('startupMs')
      if (c.layout === 'session') {
        // the fresh session makes its ankur dir on its first prompt: a short line that needs no tool work
        const prompt = 'Reply with the single word ok.'
        tmux(['send-keys', '-t', exact(session), '-l', prompt])
        await waitFor(session, new RegExp(prompt.replace(/\./g, '\\.')), 10000)
        tmux(['send-keys', '-t', exact(session), 'Enter'])
        await finishSession(at, live, 90000)
        lap('promptToDirMs')
        const notDone = await waitReplyDone(session, prompt, 120000)
        lap('dirToReplyDoneMs')
        if (notDone !== '') throw new Error(`the first reply did not finish ${notDone}`)
        await openFloor(session, '')
      } else await openFloor(session, flat(dir))
      lap('floorMs')
      ph.enterPresses = lastFloorTries
      shots[c.file] = capture(session)
      if (plain(shots[c.file] as string).trim() === '') throw refuse({ ok: false, error: `the ${c.width} capture is empty` })
      const why = passOutcome(c, shots[c.file] as string)
      if (why !== undefined) {
        // a capture without the floor frame is never kept, whatever its layout
        skipped.push(why)
        failed = true
        delete shots[c.file]
      }
    } catch (e) {
      // a pass that fails to run is left out of the record; a docked one is required, so it refuses
      if (c.layout === 'docked') {
        unhook()
        throw e
      }
      skipped.push(`${c.file}: ${e instanceof Error ? e.message : String(e)}`)
      failed = true
      delete shots[c.file]
    } finally {
      killSession(session)
      rmSync(cwd, { recursive: true, force: true })
    }
  }
  const done = PASSES.filter((p) => shots[p.file] !== undefined)
  for (const c of done) writeFileSync(path.join(out, c.file), shots[c.file] as string)
  unhook()
  writeFileSync(path.join(out, 'record.json'), JSON.stringify(captureRecord({ slug, head, runDir: flat(dir), passes: done, ts: new Date().toISOString(), skipped, timings })))
  return { ok: !failed, slug, head, dir: flat(out), files: done.map((c) => c.file), skipped, timings }
}
