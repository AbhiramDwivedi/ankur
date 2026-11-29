// floor-captures: starts a fresh `claude` with a crew worktree's plugin in a tmux session named after the crew slug, opens
// `/floor <run dir>` and captures the screen at 80x24, 120x40 and 200x50 into <ankur dir>/captures/<slug>/. The record it writes last is what
// the land and finish gates read. The driving helpers are shared with checks/real-cli-floor-screens.e2e.ts. Never imports factory.ts.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { flat, need, refuse } from '../core.ts'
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
    await sleep(500)
  }
  return false
}

/** Starts claude with `pluginDir` in tmux session `session` of the given size, answers the trust prompt and returns once the prompt is up. */
export async function startClaude(session: string, cols: number, rows: number, cwd: string, pluginDir: string): Promise<boolean> {
  killSession(session)
  if (!tmux(['new-session', '-d', '-s', session, '-x', String(cols), '-y', String(rows), '-c', cwd, 'claude', '--plugin-dir', pluginDir]).ok) return false
  // a fresh dir asks to trust it, and its default answer is "No, exit": pick "Yes, I trust this folder"
  await waitFor(session, /Yes, I trust this folder|auto mode on|shift\+tab/, 30000)
  if (/Yes, I trust this folder/.test(plain(capture(session)))) {
    await sleep(1500)
    tmux(['send-keys', '-t', exact(session), 'Down'])
    await sleep(1000)
    tmux(['send-keys', '-t', exact(session), 'Enter'])
  }
  await sleep(8000)
  return true
}

/** Types a slash command line into the session and waits for the floor's Crews tab. */
export async function openFloor(session: string, args: string): Promise<void> {
  tmux(['send-keys', '-t', exact(session), '-l', `/floor ${args}`])
  await sleep(500)
  tmux(['send-keys', '-t', exact(session), 'Enter'])
  await waitFor(session, /Crews/, 30000)
  await sleep(1500)
}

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
  for (const c of CAPTURES) {
    const cwd = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), 'ankur-floor-cwd-')))
    try {
      if (!(await startClaude(session, c.cols, c.rows, cwd, plugin))) throw refuse({ ok: false, error: 'tmux could not start the session' })
      await openFloor(session, flat(dir))
      shots[c.width] = capture(session)
    } finally {
      killSession(session)
      rmSync(cwd, { recursive: true, force: true })
    }
    if (plain(shots[c.width] as string).trim() === '') throw refuse({ ok: false, error: `the ${c.width} capture is empty` })
  }
  for (const c of CAPTURES) writeFileSync(path.join(out, `${c.width}.txt`), shots[c.width] as string)
  writeFileSync(path.join(out, 'record.json'), JSON.stringify({ slug, head, runDir: flat(dir), widths: CAPTURES.map((c) => c.width), ts: new Date().toISOString() }))
  return { ok: true, slug, head, dir: flat(out), files: CAPTURES.map((c) => `${c.width}.txt`) }
}
