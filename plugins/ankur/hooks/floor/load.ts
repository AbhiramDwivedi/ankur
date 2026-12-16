// Reads an ankur run dir through the engine's $.fs (the module has no Node) and folds it into the
// FloorView the band and the pane draw. events.jsonl is read by byte ranges from where the last poll
// stopped, so a poll costs one stat when nothing changed and only the new lines when something did.
import { createReducer, type Plan, type PlanCrew, type Reducer, type Crew } from './reduce.ts'
import { engineCloseCounts, runFinished } from '../../bin/run-end.ts'
import { RUN_MARKERS } from '../../bin/names-pure.ts'
import { renderMermaidAscii, type AsciiRenderOptions } from './vendor/zombie-mermaid.js'
import { agentLabel, agentRole, agentWords, isAgentId, TEXT, withoutGoalId } from './text.ts'
import { GLYPH } from './style.ts'
import { parseWorkspacePick, pickMatchesCwd, workspacePickPath } from '../session-dir.ts'
import type { AdrView, CostSummary, CrewView, DecisionView, DiagramView, FloorView, NeedView, SetupView } from './types.ts'

// The slice of $.fs the loader uses; the hook hands it `$.fs`.
export interface Fs {
  read(path: string, options?: { offset?: number; length?: number }): Promise<unknown>
  stat(path: string): Promise<{ kind: string; size: number; mtimeMs: number }>
  list(path?: string): Promise<readonly { name: string; kind: string; size: number; mtimeMs: number }[]>
  exists(path: string): Promise<boolean>
}

const CHUNK = 1024 * 1024
const HEAD_BLOCK = 64 * 1024
// large enough that a run's whole decisions.md is read, so the row count the pane gives is the file's own
const DECISIONS_TAIL = 8 * 1024 * 1024
const INBOX_TAIL = 2 * 1024 * 1024

// loadedAt stays 0 until something has read: a read that found no run, or failed, passes the time it read at.
export const emptyView = (error: string | null = null, now = 0): FloorView => ({
  source: 'none', dir: null, goal: null, loadedAt: now, eventLines: 0, finishedAt: null, approvedAt: null, own: null, pinned: false,
  crews: [], needs: [], decisions: [], adrs: [], diagrams: [], cost: null, newestEventAt: null, error, setup: null,
})

const text = async (fs: Fs, path: string, options?: { offset?: number; length?: number }): Promise<string> => {
  const got = await fs.read(path, options)
  return typeof got === 'string' ? got : ''
}
const sigOf = async (fs: Fs, path: string): Promise<string | null> => {
  try {
    const s = await fs.stat(path)
    return `${s.size}:${s.mtimeMs}`
  } catch {
    return null
  }
}
// Paths are kept in forward-slash form, which every platform's file calls accept: on Windows the
// engine hands `C:\work\app`, and the helpers below split only on '/'.
export const slash = (p: string): string => p.replace(/\\/g, '/')
const trim = (p: string): string => slash(p).replace(/(.)\/+$/, '$1')
const parent = (p: string): string => trim(p).replace(/\/[^/]*$/, '') || '/'
const base = (p: string): string => trim(p).replace(/^.*\//, '')

// `p` made absolute against `from`, with `.` and `..` folded; keeps a leading `C:` or `/`.
function resolve(from: string, p: string): string {
  const abs = /^([A-Za-z]:)?\//.test(slash(p)) ? slash(p) : `${trim(from)}/${slash(p)}`
  const [head = '', ...rest] = abs.split('/')
  const out: string[] = []
  for (const seg of rest) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') out.pop()
    else out.push(seg)
  }
  return `${head}/${out.join('/')}`
}

// The repo's git common dir, where ankur keeps its runs: `<repo>/.git` in a normal checkout; in a
// linked worktree (or a submodule) `.git` is a file naming the gitdir, whose `commondir` file points
// back at the shared one. Null outside git.
export async function gitCommonDir(fs: Fs, repo: string): Promise<string | null> {
  const dotgit = `${trim(repo)}/.git`
  let kind: string
  try {
    kind = (await fs.stat(dotgit)).kind
  } catch {
    return null
  }
  if (kind === 'dir') return dotgit
  if (kind !== 'file') return null
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(await text(fs, dotgit))
  if (!m?.[1]) return null
  const gitdir = resolve(trim(repo), m[1])
  try {
    const common = (await text(fs, `${gitdir}/commondir`)).trim()
    if (common !== '') return resolve(gitdir, common)
  } catch {
    // no commondir: a submodule's gitdir is its own common dir
  }
  return gitdir
}

// The repo the floor reads runs from: the session cwd when it is a git checkout, else the repo a workspace session picked
// (hooks/session-dir.ts), else the cwd as it is (which then shows no run). A pick that cannot be read counts as none.
export async function floorRepo(fs: Fs, cwd: string, home: string | undefined, sessionId: string | undefined): Promise<string> {
  if ((await gitCommonDir(fs, cwd)) !== null) return cwd
  if (home === undefined || home === '' || sessionId === undefined || sessionId === '') return cwd
  try {
    const pick = parseWorkspacePick(await text(fs, workspacePickPath(home, sessionId)))
    if (pick !== undefined && pickMatchesCwd(pick, cwd)) return pick.repo
  } catch {
    // no pick yet
  }
  return cwd
}

// UTF-8 byte length of a JS string, to turn the consumed part of a text read back into a byte offset.
function utf8Len(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++ }
    else n += 3
  }
  return n
}

const num = (v: unknown): number | null => {
  if (typeof v === 'number') return v
  if (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) return Number(v)
  return null
}
const s = (v: unknown): string | null => (typeof v === 'string' ? v : null)

// The run's short title: the newest plan.goals entry whose first line is `# Goal <id>: <text>`, else plan.goal; cut at the first
// ` (` or `;`, a leading `ankur ` dropped; whole, each view cuts to its own room.
export function shortTitle(plan: Pick<Plan, 'goal' | 'goals'>): string | null {
  let text: string | null = null
  for (const g of [...plan.goals].reverse()) {
    text = goalHeading(g.goal ?? '')
    if (text !== null) break
  }
  text ??= plan.goal
  return text === null ? null : shortened(text)
}

// The text of a goal entry's first line `# Goal <id>: <text>`, or null when it has no such line.
const goalHeading = (goal: string): string | null => /^# Goal [^:\n]+: *(.+)$/m.exec(goal.split('\n')[0] ?? '')?.[1] ?? null

const shortened = (text: string): string | null => {
  const cut = text.split(/ \(|;/)[0]!.replace(/^ankur\s+/i, '').trim()
  return cut === '' ? null : cut
}

// A crew's goal for the detail: when it equals a plan.goals id, that goal's short title; any other goal as it is.
function crewGoal(goal: string | null, goals: Pick<Plan, 'goals'>['goals']): string | null {
  const entry = goal === null ? undefined : goals.find(g => g.id === goal)
  return entry === undefined ? goal : shortened(goalHeading(entry.goal) ?? entry.goal) ?? goal
}

// A repo path pattern as a regex: `**` crosses folders, `*` and `?` stay inside one.
function globRegex(glob: string): RegExp {
  const body = slash(glob).replace(/^\.\//, '').replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\/?|\*|\?/g, m => (m === '*' ? '[^/]*' : m === '?' ? '[^/]' : m === '**' ? '.*' : '(?:.*/)?'))
  return new RegExp(`^${body}$`)
}

// The ADR files a plan crew owns (an exact repo path, or a glob that covers the file), in number order.
function ownedAdrs(all: AdrView[], adrDir: string, owns: string[]): AdrView[] {
  const patterns = owns.map(globRegex)
  return all.filter(a => patterns.some(p => p.test(`${adrDir}/${a.file}`)))
}

function planOf(raw: Record<string, unknown>): Plan {
  const crews: PlanCrew[] = (Array.isArray(raw.crews) ? raw.crews : []).flatMap((c: Record<string, unknown>) =>
    typeof c?.slug === 'string'
      ? [{
          slug: c.slug,
          stage: num(c.stage),
          verdict: s(c.verdict),
          status: (['planned', 'running', 'merged', 'dropped'].includes(c.status as string) ? c.status : null) as PlanCrew['status'],
          goal: s(c.goal),
          owns: Array.isArray(c.owns) ? c.owns.filter((o): o is string => typeof o === 'string') : [],
          estAgents: num(c.estAgents),
        }]
      : [])
  return {
    goal: s(raw.goal), version: num(raw.version),
    approval: raw.approval === 'auto' || raw.approval === 'client' ? raw.approval : null,
    approvedAt: s(raw.approvedAt), crews,
    goals: (Array.isArray(raw.goals) ? raw.goals : []).flatMap((g: Record<string, unknown>) =>
      typeof g?.id === 'string' && typeof g?.goal === 'string'
        ? [{ id: g.id, goal: g.goal, approval: g.approval === 'auto' || g.approval === 'client' ? g.approval : null, approvedAt: s(g.approvedAt) }]
        : []),
  }
}

// work, QC, runner and retry agents of a crew, the project manager apart: runner by type, else a second or later
// attempt (<slug>-<role>-<n>, n >= 2), else QC by type, else work.
function countsOf(c: Crew): CrewView['counts'] {
  const counts = { work: 0, qc: 0, runner: 0, retry: 0 }
  for (const m of c.members) {
    const n = /^.+-(\d+)$/.exec(m.name.startsWith(`${c.slug}-`) ? m.name.slice(c.slug.length + 1) : '')?.[1]
    if (m.type === 'ankur:runner') counts.runner++
    else if (n !== undefined && Number(n) >= 2) counts.retry++
    else if (m.type === 'ankur:qc-engineer') counts.qc++
    else counts.work++
  }
  // the reducer's QC rounds, by spawn order; a crew built without them (an older caller) counts each QC engineer as before
  return typeof c.qcRounds === 'number' ? { ...counts, rounds: c.qcRounds } : counts
}

export function crewView(c: Crew, qc: CrewView['qc'] = null, goals: Plan['goals'] = []): CrewView {
  // an agent the engine names by id is shown as `<slug>-<role>[-n]`, so the view words it like any other member
  const seen = new Map<string, number>()
  const labels = new Map<string, string>()
  for (const m of c.members) {
    const role = agentRole(m.role ?? null, m.type)
    const nth = (seen.get(role ?? '') ?? 0) + (isAgentId(m.name) ? 1 : 0)
    seen.set(role ?? '', nth)
    labels.set(m.name, agentLabel(m.name, c.slug, role, nth))
  }
  const members = [...(c.projectManager ? [c.projectManager] : []), ...c.members].map(m => ({
    name: labels.get(m.name) ?? m.name, type: m.type, model: m.model, effort: m.effort, state: m.state, detail: m.detail,
  }))
  // the stalled agent when the engine names it by id
  const first = c.stuck === null ? undefined : /^\S+/.exec(c.stuck.detail)?.[0]
  const stalled = first !== undefined && isAgentId(first) ? first : undefined
  const label = stalled === undefined ? undefined : labels.get(stalled) ?? stalled
  return {
    slug: c.slug, stage: c.stage, status: c.status, goal: crewGoal(c.goal, goals), estAgents: c.estAgents, members, qc, counts: countsOf(c),
    latest: c.latest?.text ?? null, latestTs: c.latest?.ts ?? null,
    stuck: c.stuck === null ? null : {
      kind: c.stuck.kind, minutes: c.stuck.minutes,
      detail: label === undefined ? c.stuck.detail : c.stuck.detail.replace(stalled!, agentWords(label, c.slug)),
      // the role stands for an id-named agent, as the last word of a name does for another
      agent: label === undefined ? c.stuck.detail.replace(/ stalled .*$/, '') : label === stalled ? 'agent' : label.slice(c.slug.length + 1),
    },
  }
}

// Drops a goal-id prefix, a commit hash (a whole hex word of 7 to 40 characters holding a digit and a letter a-f), the " at" before it and a bracket pair it leaves empty.
function cleanDecision(t: string): string {
  const hashless = withoutGoalId(t).replace(/(\s+at\s+)?(?<![\w])[0-9a-f]{7,40}(?![\w])/gi, (m, at: string | undefined) => {
    const word = at ? m.slice(at.length) : m
    return /\d/.test(word) && /[a-f]/i.test(word) ? '' : m
  })
  return hashless.replace(/\(\s*\)/g, '').replace(/ {2,}/g, ' ').trim()
}

const pad2 = (n: number) => String(n).padStart(2, '0')

// A decision line carries only HH:MM. Each row takes the first day, from the previous row's instant on, on which that time is not earlier; the first row starts from the `## Run <iso>` heading.
export function parseDecisions(md: string): DecisionView[] {
  const out: DecisionView[] = []
  let run = ''
  let prev: Date | null = null
  for (const line of md.split('\n')) {
    const h = /^## Run (.*)$/.exec(line)
    if (h) {
      run = h[1] ?? ''
      const at = new Date(run.split(/\s/)[0] ?? '')
      at.setSeconds(0, 0) // a row carries HH:MM only, so its minute is not earlier than the heading's own
      prev = Number.isNaN(at.getTime()) ? null : at
      continue
    }
    const d = /^- (\d\d):(\d\d) \| ([^|]*)\|?([^|]*)/.exec(line)
    if (!d) continue
    let time = `${d[1]}:${d[2]}`
    if (prev) {
      const at = new Date(prev.getFullYear(), prev.getMonth(), prev.getDate(), Number(d[1]), Number(d[2]))
      if (at < prev) at.setDate(at.getDate() + 1)
      prev = at
      time = `${pad2(at.getDate())} ${TEXT.months[at.getMonth()]} ${time}`
    }
    out.push({ run, time, text: cleanDecision((d[3] ?? '').trim()), why: cleanDecision((d[4] ?? '').trim()) })
  }
  return out
}

export function diagramsOf(md: string): DiagramView[] {
  const out: DiagramView[] = []
  let heading = ''
  const lines = md.split('\n')
  const at = (i: number) => lines[i] ?? ''
  for (let i = 0; i < lines.length; i++) {
    const h = /^#{1,4} (.*)$/.exec(at(i))
    if (h) heading = h[1] ?? ''
    if (at(i).trim() !== '```mermaid') continue
    const body: string[] = []
    for (i++; i < lines.length && at(i).trim() !== '```'; i++) body.push(at(i))
    const source = body.join('\n')
    out.push({ heading, lines: asciiOf(source, { useAscii: false, colorMode: 'none', paddingY: 1 }), source })
  }
  return out
}

// The renderer's box art for a mermaid source, one string per line, or null when it throws (a syntax or diagram kind it does not
// draw: the source is the client's own doc, so this is an expected outcome, not a fault) or draws nothing.
function asciiOf(source: string, options: AsciiRenderOptions): string[] | null {
  try {
    const drawn = renderMermaidAscii(source, options).split('\n').map(l => l.trimEnd())
    while (drawn.length > 0 && drawn[drawn.length - 1] === '') drawn.pop()
    return drawn.length === 0 ? null : drawn
  } catch {
    return null
  }
}

// ---- a diagram fitted to the pane ------------------------------------------------------------------------------------------------------

// How the Design tab draws one diagram: box art whose widest line fits, an outline list wrapped to the pane, or (a kind the floor
// cannot read) the source as code.
export type DiagramFit = { kind: 'art' | 'list'; lines: string[] } | { kind: 'source' }

const COMPACT: AsciiRenderOptions = { useAscii: false, colorMode: 'none', paddingX: 1, boxBorderPadding: 0, paddingY: 1 }
const HANG = 2 // cells a wrapped outline line is indented under its first

const widthOf = (lines: string[]): number => Math.max(0, ...lines.map(l => [...l].length))

function kindOf(source: string): 'flowchart' | 'sequence' | null {
  const first = source.split('\n').map(l => l.trim()).find(l => l !== '' && !l.startsWith('%%') && l !== '---') ?? ''
  if (/^sequenceDiagram\b/.test(first)) return 'sequence'
  return /^(graph|flowchart)\b/i.test(first) ? 'flowchart' : null
}

// A label cut at its first comma or ` (`.
const shortAlias = (label: string): string => label.replace(/(,| \().*$/, '').trim()

// The source made narrower: a flowchart stacked top down with only the first `<br/>` segment of each label (the cut keeps a quoted
// label's closing quote); a sequence diagram with each participant's alias cut short.
function narrowerSource(source: string, kind: 'flowchart' | 'sequence'): string {
  if (kind === 'sequence') return source.replace(/^(\s*(?:participant|actor)\s+\S+\s+as\s+)(.*)$/gim, (_m, head: string, label: string) => head + shortAlias(label))
  return source
    .replace(/^(\s*(?:graph|flowchart)\s+)(?:LR|RL)\b/im, '$1TD')
    .replace(/"[^"]*"|<br\s*\/?>[^\]})|\n]*/gi, m => (m.startsWith('"') ? m.replace(/<br\s*\/?>[^"]*/i, '') : ''))
}

const plain = (t: string): string => t.trim().replace(/^"(.*)"$/s, '$1').replace(/<br\s*\/?>/gi, ' ').replace(/\s+/g, ' ').trim()

const CLOSER: Record<string, string> = { '[[': ']]', '[(': ')]', '((': '))', '{{': '}}', '[/': '/]', '[\\': '\\]', '[': ']', '(': ')', '{': '}', '>': ']' }
const NODE_ID = /^[\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+)*/u
const ARROW = /^(?:(?:--|==|-\.)\s+(.+?)\s+(?:-->|==>|-\.->|---|===)|<?-{2,}>?|<?={2,}>?|<?-\.+-?>?|~~~)(?:\s*\|([^|]*)\|)?/

// One node reference at the start of `s`: its id, its label when it carries a shape, and the rest of the statement.
function readNode(s: string): { id: string; label: string | null; rest: string } | null {
  const id = NODE_ID.exec(s)?.[0]
  if (id === undefined) return null
  let rest = s.slice(id.length)
  let label: string | null = null
  const open = /^(\[\[|\[\(|\(\(|\{\{|\[\/|\[\\|\[|\(|\{|>)/.exec(rest)?.[0]
  if (open !== undefined) {
    const close = CLOSER[open] ?? ''
    let quoted = false
    let end = -1
    for (let i = open.length; i < rest.length; i++) {
      if (rest[i] === '"') quoted = !quoted
      else if (!quoted && rest.startsWith(close, i)) { end = i; break }
    }
    if (end >= 0) {
      label = plain(rest.slice(open.length, end))
      rest = rest.slice(end + close.length)
    }
  }
  return { id, label, rest: rest.replace(/^:::[\w-]+/, '') }
}

type Link = { from: string; to: string; text: string }

// The edges of a flowchart, one per arrow, from -> to with the edge label (a chain `A --> B --> C` is two edges; `A & B --> C` two).
function flowLinks(source: string): Link[] {
  const names = new Map<string, string>()
  const links: { from: string; to: string; text: string }[] = []
  for (const raw of source.split(/\n|;/)) {
    let s = raw.trim()
    if (s === '' || s.startsWith('%%') || /^(graph|flowchart|subgraph|direction|classDef|class|style|linkStyle|click|accTitle|accDescr)\b/i.test(s) || /^end$/i.test(s)) continue
    let prev: string[] | null = null
    let via: string | null = null
    for (;;) {
      const ids: string[] = []
      for (;;) {
        const n = readNode(s)
        if (n === null) break
        if (n.label !== null) names.set(n.id, n.label)
        ids.push(n.id)
        s = n.rest.trimStart()
        if (!s.startsWith('&')) break
        s = s.slice(1).trimStart()
      }
      if (ids.length === 0) break
      if (prev !== null && via !== null) for (const f of prev) for (const t of ids) links.push({ from: f, to: t, text: via })
      prev = ids
      const arrow = ARROW.exec(s)
      if (arrow === null) break
      via = plain(arrow[1] ?? arrow[2] ?? '')
      s = s.slice(arrow[0].length).trimStart()
    }
  }
  return links.map(l => ({ from: names.get(l.from) ?? l.from, to: names.get(l.to) ?? l.to, text: l.text }))
}

const SEQ_MESSAGE = /^([\p{L}\p{N}_]+)\s*(?:-->>|->>|--x|-x|--\)|-\)|-->|->)\s*[+-]?\s*([\p{L}\p{N}_]+)\s*:\s*(.*)$/u

// The messages of a sequence diagram, from -> to with the message text, participants named by their alias.
function sequenceLinks(source: string): Link[] {
  const names = new Map<string, string>()
  const links: Link[] = []
  for (const raw of source.split('\n')) {
    const s = raw.trim()
    const who = /^(?:participant|actor)\s+(\S+)(?:\s+as\s+(.+))?$/i.exec(s)
    if (who !== null) { names.set(who[1] ?? '', plain(who[2] ?? who[1] ?? '')); continue }
    const m = SEQ_MESSAGE.exec(s)
    if (m !== null) links.push({ from: m[1] ?? '', to: m[2] ?? '', text: plain(m[3] ?? '') })
  }
  return links.map(l => ({ from: names.get(l.from) ?? l.from, to: names.get(l.to) ?? l.to, text: l.text }))
}

// A text wrapped at spaces to `width` cells with the continuation lines indented; a word longer than a line is broken at the width.
export function wrapHanging(text: string, width: number, indent = HANG): string[] {
  const out: string[] = []
  let line = ''
  const room = () => Math.max(1, width - (out.length === 0 ? 0 : indent))
  const flush = () => { out.push((out.length === 0 ? '' : ' '.repeat(indent)) + line); line = '' }
  for (const word of text.split(' ').filter(w => w !== '')) {
    let w = [...word]
    if (line !== '' && [...line].length + 1 + w.length > room()) flush()
    while (line === '' && w.length > room()) {
      const n = room()
      line = w.slice(0, n).join('')
      flush()
      w = w.slice(n)
    }
    line = line === '' ? w.join('') : `${line} ${w.join('')}`
  }
  if (line !== '' || out.length === 0) flush()
  return out
}

// The outline of a diagram, one wrapped entry per edge or message; null when the source holds none.
function outlineOf(source: string, kind: 'flowchart' | 'sequence', columns: number): string[] | null {
  const links = kind === 'sequence' ? sequenceLinks(source) : flowLinks(source)
  if (links.length === 0) return null
  return links.flatMap(l => {
    const head = `${l.from} ${GLYPH.arrow} ${l.to}`
    return wrapHanging(kind === 'sequence' ? (l.text === '' ? head : `${head}: ${l.text}`) : (l.text === '' ? head : `${head} (${l.text})`), columns)
  })
}

const fits = new Map<string, DiagramFit>()
const FITS_MAX = 200

// One diagram fitted to `columns`: the first of the loaded drawing, the compact drawing, the compact drawing of the narrower source
// and the outline whose widest line is within `columns`. A kind the floor cannot outline falls to its source. Cached by
// diagram and width, as a render of a big diagram costs a few milliseconds and the pane draws on every poll.
export function fitDiagram(g: DiagramView, columns: number): DiagramFit {
  const key = `${columns}\n${g.source}`
  const hit = fits.get(key)
  if (hit !== undefined) return hit
  const kind = kindOf(g.source)
  const steps: (() => string[] | null)[] = [
    () => g.lines,
    () => asciiOf(g.source, COMPACT),
    () => (kind === null ? null : asciiOf(narrowerSource(g.source, kind), COMPACT)),
  ]
  let fit: DiagramFit | null = null
  for (const step of steps) {
    const lines = step()
    if (lines !== null && widthOf(lines) <= columns) { fit = { kind: 'art', lines }; break }
  }
  if (fit === null) {
    const list = kind === null ? null : outlineOf(g.source, kind, columns)
    fit = list === null ? { kind: 'source' } : { kind: 'list', lines: list }
  }
  if (fits.size >= FITS_MAX) fits.clear()
  fits.set(key, fit)
  return fit
}

// A run is finished by the one rule bin/run-end.ts holds (the retro counts with it too), read from the plan as parsed.
const isFinished = (r: RunState): boolean => runFinished(r.rawPlan)

// Whether a session folder is a run: it holds one of RUN_MARKERS. Every session gets a folder, so one with none of them never started a
// run. A run before its plan holds the decision log /ankur:run opens first, or the client brief.
export async function isRunDir(fs: Fs, dir: string): Promise<boolean> {
  for (const file of RUN_MARKERS) {
    try {
      if (await fs.exists(`${dir}/${file}`)) return true
    } catch {
      // unreadable: the next marker may still say
    }
  }
  return false
}

// The newest mtime of a run's markers and its events file, or 0 when none has one: how recent a run with no plan is.
async function activityOf(fs: Fs, dir: string): Promise<number> {
  let t = 0
  for (const file of [...RUN_MARKERS, 'events.jsonl']) {
    try { t = Math.max(t, (await fs.stat(`${dir}/${file}`)).mtimeMs) } catch { /* not there */ }
  }
  return t
}

// The main session's own work, folded from its main-work event lines (docs/events.schema.json): the newest stage it showed, the ankur
// agents still running and the question cards still open, each by the tool_use_id that pairs its start with its end.
export interface SetupAcc {
  first: string | null
  last: string | null
  stage: SetupView['stage'] | null
  agents: Map<string, SetupView['agents'][number]>
  asks: Map<string, { questions: number; since: string }>
}
export const newSetup = (): SetupAcc => ({ first: null, last: null, stage: null, agents: new Map(), asks: new Map() })

const SKILL_STAGE: Record<string, SetupView['stage']> = { 'ankur:init': 'architecture', 'ankur:brief': 'requirements' }

// Folds one parsed event line into `acc`; any line that is not a valid main-work line changes nothing.
export function foldSetup(acc: SetupAcc, o: Record<string, unknown>): void {
  if (o?.event !== 'main-work' || o.v !== 1 || typeof o.ts !== 'string' || Number.isNaN(Date.parse(o.ts))) return
  const ts = o.ts
  const call = typeof o.call === 'string' && o.call !== '' ? o.call : null
  switch (o.step) {
    case 'skill': {
      const stage = typeof o.skill === 'string' ? SKILL_STAGE[o.skill] : undefined
      if (stage !== undefined) acc.stage = stage
      break
    }
    case 'agent':
      if (call === null || typeof o.type !== 'string' || o.type === '') return
      acc.agents.set(call, { type: o.type, title: s(o.title), model: s(o.model), since: ts })
      if (o.mode === 'plan' || o.mode === 'amend') acc.stage = 'plan'
      break
    case 'agent-done':
      if (call === null) return
      acc.agents.delete(call)
      break
    case 'ask':
      if (call === null) return
      acc.asks.set(call, { questions: typeof o.questions === 'number' && o.questions >= 0 ? Math.floor(o.questions) : 0, since: ts })
      break
    case 'ask-done':
      if (call === null) return
      acc.asks.delete(call)
      break
    case 'reset':
      acc.agents.clear()
      acc.asks.clear()
      break
    default:
      return
  }
  if (acc.first === null || Date.parse(ts) < Date.parse(acc.first)) acc.first = ts
  if (acc.last === null || Date.parse(ts) > Date.parse(acc.last)) acc.last = ts
}

// The setup a run shows until its plan is approved. `start` is the `## Run` heading's time; `plan` the plan as read, or null.
// A Workflow logs its start but not its end (it runs on after its call returns), so one that started before the plan file was last
// written counts as over: planWrittenMs is that write's time, or null with no plan file.
export function setupView(acc: SetupAcc, start: string | null, plan: Pick<Plan, 'crews' | 'approvedAt'> | null, planWrittenMs: number | null = null): SetupView {
  for (const [call, a] of acc.agents) if (a.type.startsWith('workflow:') && planWrittenMs !== null && Date.parse(a.since) <= planWrittenMs) acc.agents.delete(call)
  // what was left open before the newest `## Run` heading belongs to an earlier run in the same folder
  const startMs = start === null ? NaN : Date.parse(start)
  if (!Number.isNaN(startMs)) {
    for (const [call, a] of acc.agents) if (Date.parse(a.since) < startMs) acc.agents.delete(call)
    for (const [call, a] of acc.asks) if (Date.parse(a.since) < startMs) acc.asks.delete(call)
  }
  const planning = [...acc.agents.values()].length > 0 && acc.stage === 'plan'
  const stage: SetupView['stage'] = plan !== null && plan.crews.length > 0 && plan.approvedAt === null && !planning ? 'approval'
    : plan !== null && plan.crews.length === 0 ? 'plan' : acc.stage ?? 'starting'
  const agents = [...acc.agents.values()].sort((a, b) => Date.parse(a.since) - Date.parse(b.since))
  const asks = [...acc.asks.values()]
  const since = asks.map(a => a.since).sort((a, b) => Date.parse(a) - Date.parse(b))[0]
  return {
    startedAt: start ?? acc.first, stage, agents,
    asking: since === undefined ? null : { questions: asks.reduce((n, a) => n + a.questions, 0), since },
    lastAt: acc.last,
  }
}

// The start time and goal of a `## Run <iso> | <goal>` heading, or nulls when the line is not one.
export function runHeading(line: string): { at: string | null; goal: string | null } {
  const m = /^## Run (\S+)(?: \| (.*))?$/.exec(line.trim())
  if (m === null) return { at: null, goal: null }
  const at = Number.isNaN(Date.parse(m[1] ?? '')) ? null : new Date(Date.parse(m[1]!)).toISOString()
  const goal = (m[2] ?? '').trim()
  return { at, goal: goal === '' ? null : goal }
}

// A run the floor shows: one with a plan, or one before its plan that did something in the last LIVE_MS (an older one was left).
async function shownRun(fs: Fs, dir: string, now: number): Promise<boolean> {
  if (await fs.exists(`${dir}/plan.json`)) return true
  if (!(await isRunDir(fs, dir))) return false
  const t = await activityOf(fs, dir)
  return t > 0 && now - t <= LIVE_MS
}

// The run dir to show: the session's own <git common dir>/ankur/<session> when it is shown (a plan.json, or run markers with activity
// in the last LIVE_MS), else the newest shown run dir under <git common dir>/ankur.
export async function newestRunDir(fs: Fs, repo: string, sessionId?: string, now = Date.now()): Promise<string | null> {
  const common = await gitCommonDir(fs, repo)
  if (common === null) return null
  const root = `${common}/ankur`
  if (sessionId && /^[A-Za-z0-9._-]+$/.test(sessionId) && sessionId !== 'shared') {
    try {
      if (await shownRun(fs, `${root}/${sessionId}`, now)) return `${root}/${sessionId}`
    } catch {
      // fall back to the newest run
    }
  }
  let entries: Awaited<ReturnType<Fs['list']>>
  try {
    entries = await fs.list(root)
  } catch {
    return null
  }
  let best: { dir: string; t: number } | null = null
  for (const e of entries) {
    if (e.kind !== 'dir' || e.name === 'shared') continue
    try {
      const dir = `${root}/${e.name}`
      if (!(await shownRun(fs, dir, now))) continue
      const t = await activityOf(fs, dir)
      if (t > 0 && (best === null || t > best.t)) best = { dir, t }
    } catch {
      // unreadable: not a run
    }
  }
  return best?.dir ?? null
}

// A run is live when its plan is approved, it is not finished, and its events file was written in the last 24 h.
export const LIVE_MS = 24 * 3_600_000

export interface Pick { dir: string | null; own: { dir: string; finishedAt: string } | null }

// Chooses the run a floor that was not told one shows: the session's own run while it is unfinished, else the newest live run (newest
// approvedAt), else the own run, else the newest run by events (newestRunDir). A run counts from its first marker (RUN_MARKERS), so a
// run still setting up, with no plan yet, is the session's own run too. It writes nothing; a poll lists <git common dir>/ankur and
// stats each run's plan.json and events.jsonl (and a run with no plan its markers), and reads a plan.json only when its mtime changed.
export function createDiscovery() {
  const plans = new Map<string, { mtimeMs: number; approvedAt: number; finished: boolean }>()
  // session folders found to hold no run, by the folder's own mtime then: a marker or a plan written into one changes it, so an
  // unchanged folder is not looked into again
  const bare = new Map<string, number>()
  let commonKey = ''
  let common: string | null = null
  return {
    async pick(fs: Fs, repo: string, sessionId: string | undefined, now: number): Promise<Pick> {
      if (commonKey !== repo) { common = await gitCommonDir(fs, repo); commonKey = repo; plans.clear(); bare.clear() }
      if (common === null) return { dir: null, own: null }
      const root = `${common}/ankur`
      let entries: Awaited<ReturnType<Fs['list']>>
      try { entries = await fs.list(root) } catch { return { dir: null, own: null } }
      let live: { dir: string; approved: number } | null = null
      let own: { dir: string; finishedAt: string; finished: boolean } | null = null
      const seen = new Set<string>()
      let newest: { dir: string; t: number } | null = null
      for (const e of entries) {
        if (e.kind !== 'dir' || e.name === 'shared') continue
        const dir = `${root}/${e.name}`
        // the session's own folder is always looked into: a folder's mtime can be coarse or 0, and its own run must never be missed
        if (e.name !== sessionId && bare.get(dir) === e.mtimeMs) { seen.add(dir); continue }
        try {
          let ps: { mtimeMs: number }
          try {
            ps = await fs.stat(`${dir}/plan.json`)
          } catch {
            // a run before its plan (its decision log or client brief is there): the session's own run, or the newest by activity;
            // never a live run to follow, which needs an approved plan
            if (!(await isRunDir(fs, dir))) { bare.set(dir, e.mtimeMs); seen.add(dir); continue }
            // one that has done nothing for LIVE_MS was left before its plan (the client walked away, init stopped): never shown
            const t = await activityOf(fs, dir)
            seen.add(dir)
            if (!(t > 0) || now - t > LIVE_MS) continue
            if (newest === null || t > newest.t) newest = { dir, t }
            if (e.name === sessionId) own = { dir, finishedAt: new Date(t).toISOString(), finished: false }
            continue
          }
          let p = plans.get(dir)
          if (p === undefined || p.mtimeMs !== ps.mtimeMs) {
            let raw: unknown = null
            try { raw = JSON.parse(await text(fs, `${dir}/plan.json`)) } catch { /* a plan being written */ }
            const approvedAt = Date.parse(String((raw as { approvedAt?: unknown } | null)?.approvedAt ?? ''))
            p = { mtimeMs: ps.mtimeMs, approvedAt, finished: raw === null ? false : runFinished(raw) }
            if (raw !== null) plans.set(dir, p)
          }
          seen.add(dir)
          let events = 0
          try { events = (await fs.stat(`${dir}/events.jsonl`)).mtimeMs } catch { /* no events yet */ }
          if (events > 0 && (newest === null || events > newest.t)) newest = { dir, t: events }
          if (e.name === sessionId) own = { dir, finishedAt: new Date(events).toISOString(), finished: p.finished }
          else if (!p.finished && !Number.isNaN(p.approvedAt) && events > 0 && now - events <= LIVE_MS && (live === null || p.approvedAt > live.approved)) live = { dir, approved: p.approvedAt }
        } catch {
          // unreadable: not a run
        }
      }
      for (const k of plans.keys()) if (!seen.has(k)) plans.delete(k)
      for (const k of bare.keys()) if (!seen.has(k)) bare.delete(k)
      if (own !== null && !own.finished) return { dir: own.dir, own: null }
      if (live !== null) return { dir: live.dir, own: own === null ? null : { dir: own.dir, finishedAt: own.finishedAt } }
      if (own !== null) return { dir: own.dir, own: null }
      return { dir: newest?.dir ?? null, own: null }
    },
  }
}

// Where the loader is in one rolled log: the highest rolled n folded, the byte offset into the live file, the lines folded.
// `mirrored`: the live file was a copy of the newest rolled file at the last poll, so none of its lines were folded.
interface Log { name: string; last: number; offset: number; lines: number; mirrored: boolean }
const newLog = (name: string): Log => ({ name, last: 0, offset: 0, lines: 0, mirrored: false })

// Whether two files hold the same bytes, `size` being the first one's size; read a chunk at a time.
async function sameFile(fs: Fs, a: string, b: string, size: number): Promise<boolean> {
  try {
    if (size === 0 || (await fs.stat(b)).size !== size) return false
    for (let offset = 0; offset < size; offset += CHUNK) {
      const length = Math.min(CHUNK, size - offset)
      if ((await text(fs, a, { offset, length })) !== (await text(fs, b, { offset, length }))) return false
    }
    return true
  } catch {
    return false
  }
}

// The verdict of a message summary: its first non-empty line is `VERDICT: PASS` or `VERDICT: FAIL`; the template line
// `VERDICT: PASS | ...` is none.
function verdictOf(summary: string): 'PASS' | 'FAIL' | null {
  const first = summary.split('\n').find(l => l.trim() !== '')?.trimStart() ?? ''
  if (/^VERDICT: (PASS|FAIL) \| /.test(first)) return null
  if (first.startsWith('VERDICT: PASS')) return 'PASS'
  if (first.startsWith('VERDICT: FAIL')) return 'FAIL'
  return null
}

const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0
const usdOk = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0)
const amountOk = (v: any): boolean => v !== null && typeof v === 'object' && count(v.tokens) && usdOk(v.usd)
const listOf = (v: unknown, ok: (x: any) => boolean): boolean => Array.isArray(v) && v.every(x => x !== null && typeof x === 'object' && ok(x))

// The summary a parsed file holds when it matches docs/cost-summary.schema.json version 1, else null. Checked whole: a
// partly valid file would draw numbers that do not add up.
export function costSummaryOf(raw: any): CostSummary | null {
  const ok = raw !== null && typeof raw === 'object' && raw.v === 1 && typeof raw.at === 'string' && !Number.isNaN(Date.parse(raw.at))
    && (raw.since === null || typeof raw.since === 'string') && amountOk(raw.run)
    && listOf(raw.models, m => typeof m.model === 'string' && amountOk(m))
    && listOf(raw.crews, c => typeof c.crew === 'string' && amountOk(c)
      && listOf(c.roles, x => typeof x.role === 'string' && count(x.spawns) && amountOk(x)))
  return ok ? (raw as CostSummary) : null
}

interface RunState {
  dir: string
  repo: string
  reducer: Reducer
  events: Log
  messages: Log
  verdicts: Map<string, 'PASS' | 'FAIL'>
  planSig: string | null
  plan: Plan | null
  rawPlan: unknown // the plan as parsed, for the run-end rule (planOf drops a crew with no slug, the rule does not)
  inboxKey: string | null // the inbox and plan signatures the needs were folded from
  decisionsSig: string | null
  decisions: DecisionView[]
  inboxSig: string | null
  needs: NeedView[]
  adrs: AdrView[] | null // every ADR file in the ADR folder; the poll lists only those a plan crew owns
  adrDir: string // the ADR folder's repo path, no trailing slash
  diagrams: DiagramView[] | null
  costSig: string | null
  cost: CostSummary | null
  setup: SetupAcc // the main session's own work, from the event log's main-work lines
  runHead: string // the last `## Run` heading of decisions.md, or ''
}

export function createLoader() {
  let st: RunState | null = null

  function reset(dir: string): RunState {
    // <repo>/.git/ankur/<session>: the repo is three levels up (for a worktree's run, the main checkout)
    st = {
      dir, repo: parent(parent(parent(dir))), reducer: createReducer(), events: newLog('events'), messages: newLog('messages'), verdicts: new Map(),
      planSig: null, plan: null, rawPlan: null, inboxKey: null, decisionsSig: null, decisions: [], inboxSig: null, needs: [],
      adrs: null, adrDir: '', diagrams: null, costSig: null, cost: null, setup: newSetup(), runHead: '',
    }
    return st
  }

  // Reads `file` from byte `from` to `size`, whole lines only; returns the offset it reached.
  async function readLines(fs: Fs, file: string, from: number, size: number, onLine: (line: string) => void, onBig: () => void): Promise<number> {
    let offset = from
    while (offset < size) {
      const length = Math.min(CHUNK, size - offset)
      const chunk = await text(fs, file, { offset, length })
      const cut = chunk.lastIndexOf('\n')
      if (cut < 0) {
        if (length < CHUNK) return offset // a partial last line: wait for its newline
        onBig() // a line over 1 MiB: skip its bytes
        offset += length
        continue
      }
      const whole = chunk.slice(0, cut + 1)
      for (const line of whole.split('\n')) if (line.trim() !== '') onLine(line)
      offset += utf8Len(whole)
    }
    return offset
  }

  // A log the engine rolls: <name>.jsonl is live, rolled files <name>.<n>.jsonl hold older lines, n ascending. The live file's
  // bytes at the roll are the new rolled file's, so the first new rolled file is read from where the live read stopped, any
  // further one from its start, then the live file from its start.
  async function readLog(fs: Fs, r: RunState, log: Log, onLine: (line: string, no: number) => void, onBig: (no: number) => void, reset: () => void): Promise<void> {
    const live = `${r.dir}/${log.name}.jsonl`
    let rolled: number[] = []
    try {
      const re = new RegExp(`^${log.name}\\.(\\d+)\\.jsonl$`)
      rolled = (await fs.list(r.dir)).flatMap(e => (e.kind === 'file' && re.test(e.name) ? [Number(re.exec(e.name)![1])] : [])).sort((a, b) => a - b)
    } catch {
      return // no run dir listing: skip this poll; a guess would read a roll as a truncation and lose or double lines
    }
    let size = 0
    let hasLive = true
    try {
      size = (await fs.stat(live)).size
    } catch {
      hasLive = false
    }
    const fresh = rolled.filter(n => n > log.last)
    if (fresh.length === 0 && size < log.offset) { // truncated: start over
      reset()
      log.offset = 0
      log.last = 0
      log.lines = 0
      for (const n of rolled) await foldRolled(fs, r, log, n, onLine, onBig, 0)
      log.last = rolled[rolled.length - 1] ?? 0
    } else {
      for (const [i, n] of fresh.entries()) await foldRolled(fs, r, log, n, onLine, onBig, i === 0 ? log.offset : 0)
      if (fresh.length > 0) { log.last = fresh[fresh.length - 1]!; log.offset = 0 }
    }
    if (!hasLive) return
    // Between the roll copy and the live rewrite the live file still equals the newest rolled file, whose lines are folded.
    const newest = rolled[rolled.length - 1]
    if (newest !== undefined && (fresh.length > 0 || log.mirrored) && log.offset === 0) {
      log.mirrored = await sameFile(fs, live, `${r.dir}/${log.name}.${newest}.jsonl`, size)
      if (log.mirrored) return
    }
    log.offset = await readLines(fs, live, log.offset, size, line => onLine(line, ++log.lines), () => onBig(log.lines + 1))
  }

  async function foldRolled(fs: Fs, r: RunState, log: Log, n: number, onLine: (line: string, no: number) => void, onBig: (no: number) => void, from: number): Promise<void> {
    const file = `${r.dir}/${log.name}.${n}.jsonl`
    let size = 0
    try {
      size = (await fs.stat(file)).size
    } catch {
      return
    }
    await readLines(fs, file, Math.min(from, size), size, line => onLine(line, ++log.lines), () => onBig(log.lines + 1))
  }

  async function readEvents(fs: Fs, r: RunState): Promise<void> {
    await readLog(
      fs, r, r.events,
      (line, no) => {
        try {
          const o = JSON.parse(line)
          foldSetup(r.setup, o)
          if (r.reducer.event(o) === 'version') r.reducer.skip('events.jsonl', no, 'version')
        } catch {
          r.reducer.skip('events.jsonl', no, 'json')
        }
      },
      no => r.reducer.skip('events.jsonl', no, 'json'),
      () => { r.reducer = createReducer(); r.setup = newSetup() },
    )
  }

  // The newest line of each crew that starts with a verdict (the rule of the UI's verdictOf: the template
  // `VERDICT: PASS | ...` is none), in write order.
  async function readMessages(fs: Fs, r: RunState): Promise<void> {
    await readLog(
      fs, r, r.messages,
      line => {
        try {
          const o = JSON.parse(line)
          const v = verdictOf(typeof o?.summary === 'string' ? o.summary : '')
          if (v !== null && typeof o.from === 'string') r.verdicts.set(o.from, v)
        } catch {
          // a bad line carries no verdict
        }
      },
      () => {},
      () => r.verdicts.clear(),
    )
  }

  async function readPlan(fs: Fs, r: RunState): Promise<void> {
    const file = `${r.dir}/plan.json`
    const sig = await sigOf(fs, file)
    if (sig === r.planSig) return
    r.planSig = sig
    try {
      const raw = JSON.parse(await text(fs, file))
      r.plan = planOf(raw)
      r.rawPlan = raw
    } catch {
      // keep the last good plan while the file is mid-write
    }
  }

  // cost-summary.json, stat-gated like the other files. It is rewritten only at a crew start, `factory cost` or a merge, so
  // what it holds can be older than the events; the view carries `at` and the newest event for the reader to compare.
  // A file that is missing, not JSON or not the pinned shape reads as null: not recorded.
  async function readCost(fs: Fs, r: RunState): Promise<void> {
    const file = `${r.dir}/cost-summary.json`
    const sig = await sigOf(fs, file)
    if (sig === r.costSig) return
    r.costSig = sig
    if (sig === null) { r.cost = null; return }
    try {
      r.cost = costSummaryOf(JSON.parse(await text(fs, file)))
    } catch {
      r.cost = null // mid-write or not JSON: not recorded until the next write
    }
  }

  async function readDecisions(fs: Fs, r: RunState): Promise<void> {
    const file = `${r.dir}/decisions.md`
    const sig = await sigOf(fs, file)
    if (sig === r.decisionsSig || sig === null) return
    r.decisionsSig = sig
    const size = Number(sig.split(':')[0])
    const offset = Math.max(0, size - DECISIONS_TAIL)
    const body = await text(fs, file, { offset, length: size - offset })
    // a tail read starts mid-section: carry the last heading before it
    let head = ''
    if (offset > 0) {
      // the last heading before the tail, read back a block at a time
      for (let end = offset; end > 0 && head === ''; end -= HEAD_BLOCK) {
        const from = Math.max(0, end - HEAD_BLOCK)
        const block = await text(fs, file, { offset: from, length: end - from })
        head = block.split('\n').reverse().find(l => l.startsWith('## Run ')) ?? ''
      }
    }
    const all = `${head}\n${offset > 0 ? body.slice(body.indexOf('\n') + 1) : body}`
    r.decisions = parseDecisions(all)
    r.runHead = all.split('\n').reverse().find(l => l.startsWith('## Run ')) ?? ''
  }

  async function readInbox(fs: Fs, r: RunState): Promise<void> {
    const file = `${parent(r.dir)}/shared/inbox.jsonl`
    const sig = await sigOf(fs, file)
    // an engine close counts only against the plan as it stands (bin/run-end.ts), so a new plan write re-reads the inbox too
    const key = `${sig}|${r.planSig}`
    if (key === r.inboxKey) return
    r.inboxKey = key
    r.inboxSig = sig
    if (sig === null) { r.needs = []; return }
    const size = Number(sig.split(':')[0])
    const offset = Math.max(0, size - INBOX_TAIL)
    const session = base(r.dir)
    const planMtimeMs = Number((r.planSig ?? '').split(':')[1])
    const opened = new Map<string, { need: NeedView; blocking: boolean; ts: unknown }>()
    const resolved = new Set<string>()
    for (const line of (await text(fs, file, { offset, length: size - offset })).split('\n')) {
      let o: Record<string, unknown>
      try { o = JSON.parse(line) } catch { continue }
      if (typeof o?.id !== 'string') continue
      if (o.op === 'open' && o.session === session && !opened.has(o.id)) {
        opened.set(o.id, {
          need: {
            id: o.id, kind: s(o.kind) || 'decision', title: s(o.title) ?? '', session, onYes: s(o.onYes) ?? '', onNo: s(o.onNo) ?? '',
            detail: s(o.detail) ?? '', ref: s(o.ref),
          },
          blocking: o.blocking === true, ts: o.ts,
        })
      } else if (o.op === 'resolve') {
        // an engine row closes only when the run-end rule passes for it; any other row closes as before
        const it = opened.get(o.id)
        if (o.by !== 'engine') resolved.add(o.id)
        else if (it !== undefined && engineCloseCounts({ plan: r.rawPlan, planMtimeMs, item: { blocking: it.blocking, session, openTs: it.ts }, row: o }) === '') resolved.add(o.id)
      }
    }
    r.needs = [...opened.values()].filter(n => !resolved.has(n.need.id)).map(n => n.need)
  }

  async function config(fs: Fs, r: RunState): Promise<{ adr: string | null; architecture: string | null }> {
    try {
      const c = JSON.parse(await text(fs, `${r.repo}/.claude/ankur.json`))
      return { adr: s(c.adr), architecture: s(c.architecture) }
    } catch {
      return { adr: null, architecture: null }
    }
  }

  async function readDocs(fs: Fs, r: RunState): Promise<void> {
    if (r.adrs !== null && r.diagrams !== null) return
    const c = await config(fs, r)
    r.adrs = []
    if (c.adr !== null) {
      const dir = `${r.repo}/${trim(c.adr)}`
      r.adrDir = trim(c.adr)
      try {
        const files = (await fs.list(dir)).filter(f => /^\d{4}-.*\.md$/.test(f.name)).map(f => f.name).sort()
        for (const file of files) {
          const head = await text(fs, `${dir}/${file}`, { length: 2048 })
          const title = /^# (.*)$/m.exec(head)?.[1] ?? file
          const status = /^Status: *([A-Za-z-]+)/m.exec(head)?.[1] ?? ''
          r.adrs.push({ file, title, status })
        }
      } catch {
        // no ADR dir
      }
    }
    r.diagrams = []
    const arch = c.architecture !== null ? `${r.repo}/${slash(c.architecture)}` : `${r.dir}/design/architecture.md`
    try {
      r.diagrams = diagramsOf(await text(fs, arch))
    } catch {
      // no architecture doc
    }
  }

  return {
    get dir() { return st?.dir ?? null },
    async poll(fs: Fs, rawDir: string, now: number): Promise<FloorView> {
      const dir = trim(rawDir)
      // a run dir that is not there, or holds neither a run marker nor an events file, is a path that cannot be read, not a run with
      // no crews yet (a dir with its decision log, client brief or events file but no plan yet is a run that is just starting)
      if (!(await isRunDir(fs, dir)) && !(await fs.exists(`${dir}/events.jsonl`))) {
        return emptyView(TEXT.readFailed(dir, (await fs.exists(dir)) ? TEXT.noPlanFile : TEXT.noSuchFolder), now)
      }
      const r = st !== null && st.dir === dir ? st : reset(dir)
      await readPlan(fs, r)
      await readEvents(fs, r)
      await readMessages(fs, r)
      await readDecisions(fs, r)
      await readInbox(fs, r)
      await readDocs(fs, r)
      await readCost(fs, r)
      const run = r.reducer.build(r.plan, () => null)
      // a finished run is over: it has no stuck crew and keeps the inbox items still open; its end is when its events file was last written
      let finishedAt: string | null = null
      if (isFinished(r)) {
        try { finishedAt = new Date((await fs.stat(`${dir}/events.jsonl`)).mtimeMs).toISOString() } catch { finishedAt = new Date(0).toISOString() }
      }
      const done = finishedAt !== null
      const head = runHeading(r.runHead)
      const planMtimeMs = Number((r.planSig ?? '').split(':')[1])
      // until its plan is approved the run shows what its main session is doing
      const setup = done || (r.plan !== null && r.plan.approvedAt !== null) ? null : setupView(r.setup, head.at, r.plan, r.plan === null || !Number.isFinite(planMtimeMs) ? null : planMtimeMs)
      const planGoal = r.plan === null ? null : shortTitle(r.plan)
      return {
        source: 'run', dir, goal: planGoal ?? (head.goal === null ? null : shortened(head.goal)), loadedAt: now, eventLines: r.events.lines, finishedAt, approvedAt: r.plan?.approvedAt ?? null, own: null, pinned: false,
        crews: run.crews.map(c => { const v = crewView(c, r.verdicts.get(c.slug) ?? null, r.plan?.goals ?? []); return done ? { ...v, stuck: null } : v }),
        needs: r.needs, decisions: r.decisions,
        adrs: ownedAdrs(r.adrs ?? [], r.adrDir, r.plan?.crews.flatMap(c => c.owns) ?? []), diagrams: r.diagrams ?? [], cost: r.cost, newestEventAt: run.newestEventAt, error: null,
        setup,
      }
    },
  }
}

// A ui/contract fixture snapshot (state.json): the server's built state, for the states a finished run can't show.
export async function fixtureView(fs: Fs, file: string, now: number): Promise<FloorView> {
  const snap = JSON.parse(await text(fs, file))
  const run = snap.run ?? {}
  const needs: NeedView[] = (snap.requests ?? [])
    .filter((q: Record<string, unknown>) => q.status === 'open')
    .map((q: Record<string, any>) => ({ id: q.id, kind: q.kind, title: q.questions?.[0]?.question ?? q.title ?? q.kind, session: String(q.session ?? ''), onYes: String(q.onYes ?? ''), onNo: String(q.onNo ?? ''), detail: String(q.detail ?? ''), ref: typeof q.ref === 'string' ? q.ref : null }))
  const finishedAt = typeof run.finishedAt === 'string' ? run.finishedAt : null
  const decisions: DecisionView[] = (snap.decisions ?? []).map((d: Record<string, any>) => {
    const [time = '', what = '', why = ''] = String(d.text).split(' | ')
    return { run: String(d.run ?? ''), time, text: cleanDecision(what.trim()), why: cleanDecision(why.trim()) }
  })
  return {
    source: 'fixture', dir: file, goal: typeof run.goal === 'string' ? shortTitle({ goal: run.goal, goals: [] }) : null, loadedAt: now, eventLines: 0, finishedAt, approvedAt: typeof run.approvedAt === 'string' ? run.approvedAt : null, own: null, pinned: true,
    crews: (run.crews ?? []).map((c: Crew) => crewView({ ...c, projectManager: c.projectManager ?? null, members: c.members ?? [] })),
    needs, decisions, adrs: snap.adrs ?? [],
    diagrams: typeof snap.design?.architecture === 'string' ? diagramsOf(snap.design.architecture) : [],
    cost: null, newestEventAt: null, error: null, setup: null,
  }
}
