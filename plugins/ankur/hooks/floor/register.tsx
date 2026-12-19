// The factory floor: ankur's run drawn by Claude Code. A band above the prompt shows the run's
// stage it is on and what needs you; /floor opens a pane with Crews, Your move, Decisions, ADRs
// and Design. It reads the run dir ankur already writes, through $.fs, polling every 5 s; it never
// writes to it. An action fills the prompt box after a preview and a confirm; the floor never submits.
import { atom, read, update } from 'claude-code'
import type { On } from 'claude-code'

import type { Bloomed, FloorView, Look, Pictures, Tab } from './types.ts'
import type { FillView, ReadLate } from '../../types/index.d.ts'
import { CHECK_MS, crewFill, inspected, openFill, readItem, refusedBy, stuckActions, type Verb } from './actions.ts'
import { createDiscovery, createLoader, emptyView, fixtureView, floorRepo, slash, type Fs } from './load.ts'
import { band, glance, pane } from './view.tsx'
import { bandColumns } from './view/band.tsx'
import { PREVIEW_KEY, crewKey, scrollStep } from './style.ts'
import { TEXT } from './text.ts'
import { GARDEN_KEY, paintOf, sizeOf } from './garden/view.tsx'
import { BURST_SECONDS, gardenOf } from './garden/scene.ts'
import { frameOf, type Size } from './garden/frame.ts'
import { lookOf, needsSystem, systemCommand, systemLook } from './garden/look.ts'

const PANE = 'ankur-floor'
// the `key` of the band's Floor Button: the AbovePrompt hook passes it to band(), and `ui.press` matches on it
export const BAND_FLOOR_KEY = 'floor'
const TITLE = 'Factory floor'
const POLL_MS = 5000
// the most the computer's appearance may take to read (garden/look.ts)
const SYSTEM_LOOK_MS = 3000
// The dock takes the widest width the engine allows (it clamps), and the inline block is tall: the dashboard shares its rows.
const OPEN_COLUMNS = 400
const OPEN_ROWS = 60

const view = atom({ plugin: 'ankur', key: 'view' } as const, emptyView(), { shape: 'view-4' })
const tab = atom({ plugin: 'ankur', key: 'tab' } as const, 'garden' as Tab, { shape: 'tab-3' })
const expanded = atom({ plugin: 'ankur', key: 'expanded' } as const, null as string | null, { shape: 'exp-1' })
const showDone = atom({ plugin: 'ankur', key: 'showDone' } as const, false, { shape: 'done-1' })
const diagram = atom({ plugin: 'ankur', key: 'diagram' } as const, 0, { shape: 'diag-1' })
// the diagram's first visible column
const diagramX = atom({ plugin: 'ankur', key: 'diagramX' } as const, 0, { shape: 'diagx-1' })
// the Your move item whose actions show, by id
const selected = atom({ plugin: 'ankur', key: 'selected' } as const, null as string | null, { shape: 'sel-1' })
// the line whose action preview is open
const preview = atom({ plugin: 'ankur', key: 'preview' } as const, null as string | null, { shape: 'prev-1' })
// where the check of that preview stands: the line, its item, its code and the state the pane draws
const fill = atom({ plugin: 'ankur', key: 'fill' } as const, null as FillView | null, { shape: 'fill-1' })

// a read that failed after a good one: the pane keeps the last good numbers and names the failed read
const readLate = atom({ plugin: 'ankur', key: 'readLate' } as const, null as ReadLate | null, { shape: 'late-1' })

// how the garden draws: pixels until a blit says this terminal draws the Image's alt, then half-block cells
const pictures = atom({ plugin: 'ankur', key: 'pictures' } as const, 'image' as Pictures, { shape: 'pic-1' })
// which garden the picture draws: the day garden when the terminal reads as light, the night garden otherwise (garden/look.ts)
const look = atom({ plugin: 'ankur', key: 'look' } as const, 'dark' as Look, { shape: 'look-1' })
// the crew that merged last while the floor watched, for the garden's burst of petals
const bloomed = atom({ plugin: 'ankur', key: 'bloomed' } as const, null as Bloomed | null, { shape: 'bloom-1' })

// The garden's animation: what the last draw of the Garden tab showed, so a tick can paint the next frame at its size. Null
// while the tab is not drawn. `checked` turns true once a blit has said whether this terminal shows the picture.
interface Shown { view: FloorView; size: Size; mode: Pictures; bloomed: Bloomed | null; expanded: string | null; look: Look }
let shown: Shown | null = null
let checked = false
let lastFrameAt = 0
// A frame a second while the garden only sways; four a second while a crew's petals burst.
const FRAME_MS = 1000
const BURST_FRAME_MS = 250
const TICK_MS = 250

// Paints and blits the garden's next frame. A blit that says the terminal draws the Image's alt switches the garden to cells;
// any other refusal stops the animation until the tab is drawn again.
async function animate($: any): Promise<void> {
  const s = shown
  if (s === null) return
  const now = await $.clock.now()
  const bursting = s.bloomed !== null && now - s.bloomed.at < BURST_SECONDS * 1000
  if (checked && now - lastFrameAt < (bursting ? BURST_FRAME_MS : FRAME_MS)) return
  lastFrameAt = now
  const frame = frameOf(gardenOf(s.view), s.size, s.mode, paintOf({ bloomed: s.bloomed, nowMs: now, expanded: s.expanded, look: s.look }))
  try {
    const res = await $.ui.blit(frame.kind === 'image'
      ? { requestId: PANE, key: GARDEN_KEY, source: { rgba: frame.rgba, width: frame.width, height: frame.height } }
      : { requestId: PANE, key: GARDEN_KEY, cells: frame.cells })
    checked = true
    if (res?.deny === undefined) return
    if (res.fix === 'tmux-passthrough') $.ui.log(`floor: tmux holds the garden's picture back: ${res.deny}`)
    if (s.mode === 'image' && /\balt\b/i.test(String(res.deny))) {
      shown = null
      await update($, pictures, () => 'cells' as Pictures)
      return
    }
    shown = null
  } catch (err) {
    $.ui.log(`floor: the garden could not draw its next frame: ${err}`)
    shown = null
  }
}

// the slice of $.fs the floor reads with, built where a hook calls it (a const bound to a function, so the engine's scan follows `$` into it)
// The home folder, or undefined when the engine gives none: a workspace session's pick is then not read.
const homeOf = async ($: any): Promise<string | undefined> => {
  try {
    const h = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))
    return typeof h === 'string' && h !== '' ? h : undefined
  } catch {
    return undefined
  }
}

// Whether the terminal reads as light or dark, from what a mod can see: the floor's own ANKUR_GARDEN_LOOK, the theme the person
// picked in /config, COLORFGBG, then the computer's own appearance. A read that fails says nothing, so the garden falls back to
// the night one (garden/look.ts). The system command runs only when the first three say nothing.
const lookFrom = async ($: any): Promise<Look> => {
  let own: unknown
  let theme: unknown
  let colorFgBg: unknown
  try {
    // a literal name: Claude Code rejects the whole hooks module when $.env.get is given a variable (garden/look.ts LOOK_ENV)
    own = await $.env.get('ANKUR_GARDEN_LOOK')
  } catch {
    own = undefined
  }
  try {
    const rows = (await $.config.list()) as any[]
    theme = rows.find(row => row?.key === 'theme')?.value
  } catch {
    theme = undefined
  }
  try {
    colorFgBg = await $.env.get('COLORFGBG')
  } catch {
    colorFgBg = undefined
  }
  if (!needsSystem({ own, theme, colorFgBg })) return lookOf({ own, theme, colorFgBg })
  let system: Look | null = null
  try {
    const platform = (await $.session.info())?.platform
    const argv = systemCommand(platform)
    if (argv !== null) system = systemLook(platform, await $.process.run(argv, { timeoutMs: SYSTEM_LOOK_MS }))
  } catch {
    system = null
  }
  return lookOf({ own, theme, colorFgBg, system })
}

// Keeps the look atom in step with the terminal: a theme picked in /config shows at the next poll.
const followLook = async ($: any): Promise<void> => {
  const now = await lookFrom($)
  if ((await read($, look)) !== now) await update($, look, () => now)
}

// The session's id, or undefined when the engine gives none: the floor then shows the newest run.
const sessionIdOf = async ($: any): Promise<string | undefined> => {
  try {
    const id = await $.session.id()
    return typeof id === 'string' && id !== '' ? id : undefined
  } catch {
    return undefined
  }
}

// The terminal's cell size in pixels, when it has said: the garden paints its picture in the cells' own proportion.
const cellPixelsOf = async ($: any): Promise<{ width: number; height: number } | undefined> => {
  try {
    const got = (await read($, { plugin: 'engine', key: 'cellPixels' } as any)) as any
    return got && typeof got.width === 'number' && typeof got.height === 'number' ? got : undefined
  } catch {
    return undefined
  }
}

const fsOf = ($: any): Fs => ({
  read: (p, o) => $.fs.read(p, o ?? {}),
  stat: p => $.fs.stat(p),
  list: p => $.fs.list(p),
  exists: p => $.fs.exists(p),
})

// Opens the floor pane and puts the keys in it. An open id only retitles a pane that is already placed, and never moves the
// keys, so the pane is closed first and opened again with the focus request: the side panel then takes the keys.
async function takePane($: any): Promise<{ isPlaced: boolean }> {
  try {
    const idle = (await $.ui.panes()).some((p: { id: string; isFocused: boolean }) => p.id === PANE && !p.isFocused)
    if (idle) await $.ui.close({ id: PANE })
  } catch {
    // a host with no pane list or close (the test kit) opens the pane as before, and the keys stay where they were
  }
  return $.ui.open({ id: PANE, title: TITLE, focus: true, columns: OPEN_COLUMNS, rows: OPEN_ROWS })
}

// Moves the focus ring onto the tab that just became active: autoFocus acts only when the pane first takes the keys, so a later
// tab change would leave the ring (and Enter) on the tab the person left. A refusal leaves the ring where it was.
async function focusTab($: any, id: string): Promise<void> {
  try {
    await $.ui.focus({ requestId: PANE, key: `tab${id}` })
  } catch {
    // a host with no focus call (the test kit) keeps the ring where it was
  }
}

// What the engine answers for a scroll aimed at a key its last draw does not hold.
const NOT_DRAWN = /not drawn|no element/

// True when the tree holds an element under that key: the draw that returns it is the draw the engine can scroll to.
function holdsKey(node: any, key: string): boolean {
  if (node === null || typeof node !== 'object') return false
  if (Array.isArray(node)) return node.some(n => holdsKey(n, key))
  return node.props?.key === key || holdsKey(node.children, key)
}

// Asks the engine to scroll `to` into the pane's rows. Resolves true once the ask is settled (accepted, which is not logged; refused for any
// other reason, or thrown: those two are logged), and false when the engine says the key is not drawn yet: the reveal is then still owed.
async function scrollTo($: any, to: { key: string }, block: 'start' | 'nearest', what: string): Promise<boolean> {
  try {
    const res = await $.ui.scroll({ in: PANE, to, block })
    if (res?.deny && NOT_DRAWN.test(String(res.deny))) return false
    if (res?.deny) $.ui.log(`floor: the ${what} was not scrolled into view: ${res.deny}`)
  } catch (err) {
    $.ui.log(`floor: could not scroll the ${what} into view: ${err}`)
  }
  return true
}

// Where one reveal stands: the target the engine has settled, the target whose key a draw has held, and the one being asked.
interface Reveal { settled: string | null; drawn: string | null; asking: string | null }
const newReveal = (): Reveal => ({ settled: null, drawn: null, asking: null })

async function redraw($: any): Promise<void> {
  try {
    await $.ui.invalidate('ui.render')
  } catch (err) {
    $.ui.log(`floor: could not ask for a redraw: ${err}`)
  }
}

// One step of a reveal, taken by the render hook with the tree it just built. A reveal is owed until the engine accepts it:
// the tree that first holds the key is only returned (the engine draws it next, and a scroll asked now would be denied as not
// drawn), so the pane is drawn again; the render after that knows a draw held the key, and asks. A deny that says the key is
// not drawn leaves the reveal owed and asks for another draw. No timer guesses when the engine has drawn.
function revealStep($: any, r: Reveal, target: string | null, holds: boolean, ask: () => Promise<boolean>): void {
  if (target === null) {
    r.settled = null
    r.drawn = null
    return
  }
  if (r.settled === target || !holds) return
  if (r.drawn !== target) {
    r.drawn = target
    void redraw($)
    return
  }
  if (r.asking === target) return
  r.asking = target
  void ask()
    .then(done => (done ? void (r.settled = target) : redraw($)))
    .finally(() => (r.asking = null))
}

// Scrolls the open preview into the pane's visible rows.
const revealPreview = ($: any): Promise<boolean> => scrollTo($, { key: PREVIEW_KEY }, 'nearest', 'preview')

// Scrolls an expanded crew's row to the top of the pane's rows, so the detail under it (its spend by role) shows whatever
// rows lie above it.
const revealCrew = ($: any, slug: string): Promise<boolean> => scrollTo($, { key: crewKey(slug) }, 'start', 'crew')

// The check in flight, by number: opening, closing or timing out a preview takes a new number, so a check that answers
// late fills nothing and changes nothing.
let attempt = 0

function setFill($: any, f: FillView | null): Promise<unknown> {
  return Promise.all([update($, fill, () => f), update($, preview, () => f?.line ?? null)])
}
function closeFill($: any): Promise<unknown> {
  attempt++
  return setFill($, null)
}

// Opens the preview of a stuck-crew message. Only the press reads the prompt box for it: a message holds no code, so the open
// has nothing to read, and a draft is still caught before anything is filled.
async function openCrew($: any, line: string): Promise<void> {
  const mine = ++attempt
  const v = await read($, view)
  const slug = v.crews.find(c => stuckActions(c).some(a => a.text === line))?.slug ?? ''
  if (mine === attempt) await setFill($, crewFill(slug, line))
}

// Opens the preview of an inbox action: the item and its sidecar are read now, so the line carries the code held today.
async function openInbox($: any, verb: Verb, id: string): Promise<void> {
  const mine = ++attempt
  const v = await read($, view)
  const item = await readItem(fsOf($), v.source, v.dir, id, await $.session.id())
  const box = await $.prompt.read()
  if (mine === attempt) await setFill($, inspected(openFill(verb, id, null), item, box.text, true))
}

// Confirm, Try again or Check again. The item and the prompt box are read again; only a line that passes both is put in
// the box, and a line the client did not see (a changed code) is shown first. The floor never replaces a draft and never
// submits. A check that has not answered in CHECK_MS says so, and a late answer is dropped.
async function act($: any, line: string): Promise<void> {
  const f = await read($, fill)
  if (f === null || f.line !== line || f.state === 'checking' || f.state === 'filled' || f.state === 'resolved') return
  const mine = ++attempt
  await setFill($, { ...f, state: 'checking' })
  const deadline = $.clock.after(CHECK_MS, () => {
    if (mine !== attempt) return
    attempt++
    void setFill($, { ...f, state: 'stuck' })
  })
  try {
    const v = await read($, view)
    const item = f.verb === null ? null : await readItem(fsOf($), v.source, v.dir, f.item, await $.session.id())
    const box = await $.prompt.read()
    if (mine !== attempt) return
    const g = inspected(f, item, box.text, false)
    // Check again only looks; anything but a ready line is shown and waits for the client
    if (f.state === 'draft' || g.state !== 'ready') return void (await setFill($, g))
    deadline.cancel()
    const res = await $.prompt.fill({ text: g.line, mode: 'replace' })
    if (res.isFilled) $.ui.toast(TEXT.toast.filled)
    if (mine === attempt) await setFill($, res.isFilled ? { ...g, state: 'filled' } : { ...g, state: 'refused', refusal: refusedBy(res.refusal) })
  } catch (err) {
    $.ui.log(`floor: could not put the line in the prompt box: ${(err as Error)?.message ?? err}`)
    if (mine === attempt) await setFill($, { ...f, state: 'refused', refusal: 'hook' })
  } finally {
    deadline.cancel()
  }
}

// A crew that merged between two reads of the same run: the garden bursts its petals and a toast names it.
async function bloom($: any, before: FloorView, after: FloorView): Promise<void> {
  if (before.source === 'none' || before.dir !== after.dir) return
  const was = new Set(before.crews.filter(c => c.status === 'merged').map(c => c.slug))
  const now = after.crews.find(c => c.status === 'merged' && !was.has(c.slug))
  if (now === undefined) return
  const at = await $.clock.now()
  await update($, bloomed, () => ({ slug: now.slug, at }))
  $.ui.toast(TEXT.toast.bloomed(now.slug))
}

// Every hook of the floor, in order.
export function setupFloor(on: On): void {
  const loader = createLoader()
  const discovery = createDiscovery()
  // `pinned`: the person typed the target, so the floor never moves it; else each poll re-chooses (the own run, or the repo's live run)
  let target: { kind: 'run' | 'fixture'; path: string; pinned: boolean } | null = null
  let own: { dir: string; finishedAt: string } | null = null
  let session: string | undefined
  let busy = false
  let lastJson = ''
  // the last read that worked (a run, not "no run"): its target, when, and the failure that follows it, if any
  let good: { path: string; at: number } | null = null
  let late: ReadLate | null = null
  let lateJson = 'null'
  let cwd = '.'
  // the home folder, where a workspace session keeps its pick of a repo (hooks/session-dir.ts)
  let home: string | undefined
  // the reveals of the open preview and of the expanded crew
  const previewReveal = newReveal()
  const crewReveal = newReveal()
  // One poll: what changed in the target, folded into a view; null when nothing did (no redraw).
  // It takes an fs adapter and the time, never `$`: each hook builds the adapter where it calls.
  const refresh = async (fs: Fs, now: number): Promise<FloorView | null> => {
    if (busy) return null
    busy = true
    let next: FloorView
    // the failure of this read, as a line, when it failed after a read of the same run worked
    let failure: string | null = null
    try {
      if (target === null || !target.pinned) {
        const got = await discovery.pick(fs, await floorRepo(fs, cwd, home, session), session, now)
        own = got.own
        if (got.dir !== null) target = { kind: 'run', path: got.dir, pinned: false }
      } else own = null
      // no run to read: the read still happened, so the pane says so and no longer says it is reading
      next = target === null ? emptyView(null, now) : target.kind === 'fixture'
        ? await fixtureView(fs, target.path, now)
        : { ...(await loader.poll(fs, target.path, now)), own, pinned: target.pinned }
      // a run dir that went away reads as a view with an error, not as a throw
      if (next.source === 'none' && next.error !== null && good !== null && good.path === target?.path) failure = next.error
      else if (next.source !== 'none' && next.error === null) good = { path: target!.path, at: now }
    } catch (err) {
      next = emptyView(TEXT.readFailed(target!.path, String((err as Error)?.message ?? err)), now)
      if (good !== null && good.path === target?.path) failure = next.error
    } finally {
      busy = false
    }
    // a failure after a good read keeps the view and says which read failed and when the last good one was
    late = failure === null ? null : { message: failure, goodAt: good!.at }
    if (failure !== null) return null
    const { loadedAt, ...rest } = next
    const json = JSON.stringify(rest)
    if (json === lastJson) return null
    lastJson = json
    return next
  }

  // Whether the late-read note differs from the one last put on its atom (a hook then puts it, with its own `$`).
  const lateChanged = (): boolean => {
    const json = JSON.stringify(late)
    if (json === lateJson) return false
    lateJson = json
    return true
  }

  // the matcher is for the engine's scan, which refuses a second matcher-less session.start in one module; the floor draws
  // only where a person is at the prompt
  on('session.start', { isInteractive: true }, async ($, e, next) => {
    // the rest of the chain runs first, and a failure here never reaches it: the gate hooks start before the floor does
    const started = await next(e)
    try {
      await $.command.register({
        name: 'floor',
        description: 'Open the ankur factory floor: /floor [run dir] | /floor fixture <state.json>',
      })
      cwd = e.cwd
      home = await homeOf($)
      const fs = fsOf($)
      // after a hot reload the module starts over; the view atom still names what it showed
      session = await sessionIdOf($)
      const kept = await read($, view)
      // a kept view that was typed (or a fixture) stays; one the floor chose is chosen again, a view-2 view from 0.45 included
      if (kept.source !== 'none' && kept.dir !== null && (kept.pinned === true || kept.source === 'fixture')) {
        target = { kind: kept.source, path: kept.dir, pinned: true }
      }
      const first = await refresh(fs, await $.clock.now())
      if (first !== null) await update($, view, () => first)
      if (lateChanged()) await update($, readLate, () => late)
      await followLook($)
      $.clock.every(TICK_MS, () => void animate($))
      $.clock.every(POLL_MS, async () => {
        const before = await read($, view)
        const got = await refresh(fs, await $.clock.now())
        if (got !== null) await bloom($, before, got)
        if (got !== null) await update($, view, () => got)
        if (lateChanged()) await update($, readLate, () => late)
        await followLook($)
      })
    } catch {
      // nothing to draw; the gate hooks already started
    }
    return started
  })

  on('command.run', { command: 'floor' }, async ($, e) => {
    const fs = fsOf($)
    const args = e.args.trim().split(/\s+/).filter(Boolean)
    if (args[0] === 'fixture' && args[1]) target = { kind: 'fixture', path: slash(args[1]), pinned: true }
    else if (args[0]) target = { kind: 'run', path: slash(args[0]).replace(/(.)\/+$/, '$1'), pinned: true }
    else session = (await sessionIdOf($)) ?? session
    lastJson = ''
    const got = await refresh(fs, await $.clock.now())
    if (got !== null) await update($, view, () => got)
    if (lateChanged()) await update($, readLate, () => late)
    const { isPlaced } = await takePane($)
    const v = await read($, view)
    if (v.source === 'none' && v.error !== null && target !== null) return { text: TEXT.commandUnreadable(v.error) }
    const what = v.source === 'none' ? (v.error ?? 'no ankur run found') : `${v.source} ${v.dir}`
    return { text: `Factory floor ${isPlaced ? 'opened' : 'is not placed on this surface'}: ${what}` }
  })

  // The band's Floor press (Enter once the band has the keys, or a click) opens the pane here, not in the Button's onPress: that closure keeps
  // the `$` of the draw, which the engine counts as an open nobody asked for, and the pane then waits undrawn below 144 columns.
  // The `$` of the press hook is the person's press, so the open is placed at any width, as the command's is.
  on('ui.press', { component: 'AbovePrompt', element: BAND_FLOOR_KEY }, async ($, e) => {
    await takePane($)
    return { element: e.element }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const v = await read($, view)
    if (e.props.hasSurvey || v.source === 'none') return next(e)
    const el = $.ui.resolve(e) as any
    return band(el, v, () => undefined, bandColumns(e.props), BAND_FLOOR_KEY)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const el = $.ui.resolve(e) as any
    const v = await read($, view)
    if (e.props.placement === 'widget') return glance(el, v)
    const nowMs = await $.clock.now()
    const cellPixels = await cellPixelsOf($)
    const columns = e.props.bodyColumns ?? 80
    const line = await read($, preview)
    const open = await read($, expanded)
    const shade = await read($, look)
    const tree = pane(
      el,
      {
        view: v,
        tab: await read($, tab),
        expanded: await read($, expanded),
        showDone: await read($, showDone),
        diagram: await read($, diagram),
        diagramX: await read($, diagramX),
        selected: await read($, selected),
        preview: await read($, preview),
        fill: await read($, fill),
        late: await read($, readLate),
        isFocused: e.props.isFocused,
        columns,
        ...(e.props.scroll?.bodyRows === undefined ? {} : { rows: e.props.scroll.bodyRows }),
        scrollStep: scrollStep(columns),
        pictures: await read($, pictures),
        bloomed: await read($, bloomed),
        nowMs,
        ...(cellPixels === undefined ? {} : { cellPixels }),
        look: shade,
      },
      {
        onTab: t => void Promise.all([update($, tab, () => t), closeFill($)]).then(() => focusTab($, t)),
        onToggle: slug => void Promise.all([update($, expanded, cur => (cur === slug ? null : slug)), closeFill($)]),
        onToggleDone: () => void update($, showDone, cur => !cur),
        onDiagram: i => void Promise.all([update($, diagram, () => i), update($, diagramX, () => 0)]),
        onDiagramX: x => void update($, diagramX, () => x),
        // an opened preview is scrolled into view, so its Confirm and Cancel never sit below the pane's visible rows
        onPreview: line => void (line === null ? closeFill($) : openCrew($, line)),
        onPickInbox: (verb, id) => void openInbox($, verb, id),
        onSelect: id => void Promise.all([update($, selected, () => id), closeFill($)]),
        onAct: line => void act($, line),
        onOpenCrew: slug => void Promise.all([update($, expanded, () => slug), update($, tab, () => 'crews' as Tab), closeFill($)]).then(() => focusTab($, 'crews')),
      },
    )
    const d = { columns, rows: e.props.scroll?.bodyRows as number | undefined, cellPixels }
    shown = (await read($, tab)) === 'garden' && v.source !== 'none'
      ? { view: v, size: sizeOf(d), mode: await read($, pictures), bloomed: await read($, bloomed), expanded: await read($, expanded), look: shade }
      : null
    revealStep($, previewReveal, line, holdsKey(tree, PREVIEW_KEY), () => revealPreview($))
    revealStep($, crewReveal, open, open !== null && holdsKey(tree, crewKey(open)), () => revealCrew($, open as string))
    return tree
  })
}

