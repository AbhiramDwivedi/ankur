// The long-term cost guard (contract-025 section 3): finds the costs a change leaves with the client (LONG-TERM-COST lines of the designer, checker
// and QC texts, and deterministic triggers in a diff) and holds the plan or the crew until the client approves each through the inbox.
// Imports node: builtins and relative paths only, and never factory.ts (its top-level await would make an import cycle).

import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { escalate, verifiedItems } from './inbox.ts'
import { CliError, flat, git, isObj, packageName, refuse } from './core.ts'
import { writeJsonAtomic } from './lock.ts'

export type Reversal = 'cheap' | 'costly' | 'irreversible'
export type LtcLine = { what: string; later: string; reversal: Reversal }

const KIND = 'long-term-cost'
// Markdown at the line start is allowed (bullet, number, quote, bold, italic, code); the marker itself stays case-sensitive. Keep in step with ltcLinesOf in workflows/stage.js.
const LINE_RE = /^\s*(?:(?:[-*+>]|\d+[.)])\s*)*[*_`]*LONG-TERM-COST[*_`]*\s*:[*_`]*\s*(.*?)[*_`\s]*$/
// A body that is only an explicit none-word means "no cost": the line is not a cost. An empty body is NOT one: a bare marker has flagged a cost and stays (814f9f9).
// The none-word may also lead a reason: its first word is exactly none or n/a and a separator (. ; : , " - " em-dash " (") or the end follows it ("none. no new interface").
const NONE_TAIL = /[*_`]*(?:[*_`\s.]*$|[.;:,]|\s+(?:-|—)\s|\s+\()/.source
const NONE_RE = new RegExp(`^[*_\`\\s]*(?:-[*_\`\\s.]*$|(?:none|n/a)${NONE_TAIL})`, 'i')
// A body that leads with `none beyond (the) approved scope`, then ends or takes a separator as NONE_RE does, and names no `later:` or `reversal:` field is no cost either; any other lead or tail, or a body with such a field, stays a cost.
const NONE_LEAD_RE = new RegExp(`^[*_\`\\s]*none[*_\`]*\\s+beyond\\s+(?:the\\s+)?approved\\s+scope${NONE_TAIL}`, 'i')
const COST_FIELD_RE = /\|\s*(?:later|reversal)\s*:/i
const isNoneBody = (body: string): boolean => NONE_RE.test(body) || (NONE_LEAD_RE.test(body) && !COST_FIELD_RE.test(body))
const sha12 = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 12)
const sessionOf = (dir: string): string => path.posix.basename(flat(dir).replace(/\/+$/, ''))

/** The LONG-TERM-COST lines of a report text. A line with no valid reversal counts as costly. */
export function ltcLines(text: string): LtcLine[] {
  const out: LtcLine[] = []
  for (const raw of String(text ?? '').split('\n')) {
    const m = LINE_RE.exec(raw.replace(/\r$/, ''))
    if (m === null || isNoneBody(m[1])) continue
    const parts = m[1].split('|').map((s) => s.trim())
    let later = ''
    let rev = ''
    for (const p of parts.slice(1)) {
      const l = /^later:\s*(.*)$/i.exec(p)
      const r = /^reversal:\s*(.*)$/i.exec(p)
      if (l !== null && later === '') later = l[1].trim()
      else if (r !== null && rev === '') rev = r[1].trim().toLowerCase()
    }
    const reversal: Reversal = rev === 'cheap' || rev === 'costly' || rev === 'irreversible' ? rev : 'costly'
    out.push({ what: parts[0] === '' ? '(unnamed cost)' : parts[0], later, reversal })
  }
  return out
}

const DEP_KEYS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']

// The package names a package.json text declares, per section. Empty text is an empty file; text that is not JSON is null, never an empty set.
function depsOf(text: string): Map<string, Set<string>> | null {
  const out = new Map<string, Set<string>>()
  const body = text.replace(/^\uFEFF/, '')
  if (body.trim() === '') return out
  try {
    const j = JSON.parse(body)
    for (const k of DEP_KEYS) if (isObj(j?.[k])) out.set(k, new Set(Object.keys(j[k]).map(packageName)))
  } catch {
    return null
  }
  return out
}
const allNames = (m: Map<string, Set<string>>): Set<string> => new Set([...m.values()].flatMap((s) => [...s]))

/** The deterministic triggers of the change base..head: a dependency, a migration, a *.sql, a *.schema.json or a schema.* file added. */
export function ltcTriggers(repo: string, base: string, head: string): { what: string; later: string; reversal: 'costly' }[] {
  // -z: a name holding a tab, quote or newline comes back raw, not C-quoted. A failed diff or one over the 1 MB buffer of store.ts git() refuses: no triggers is not an answer.
  let d: { status: number; out: string; err: string }
  try {
    d = git(repo, ['diff', '--no-renames', '--name-status', '-z', base, head])
  } catch (e) {
    if (e instanceof CliError && /ENOBUFS/.test(e.message)) throw refuse({ error: 'long-term-cost: the git diff output is over the 1 MB size limit, so its triggers cannot be read; split the change or have the client check it by hand' })
    throw e
  }
  if (d.status !== 0) throw refuse({ error: `long-term-cost: git diff ${base}..${head} failed, so the change's triggers are unknown: ${d.err}` })
  const out: { what: string; later: string; reversal: 'costly' }[] = []
  const add = (what: string, later: string): void => {
    out.push({ what, later, reversal: 'costly' })
  }
  const toks = d.out.split('\0')
  for (let i = 0; i + 1 < toks.length; i += 2) {
    const status = toks[i]
    const file = toks[i + 1]
    if (file === undefined || (status !== 'A' && status !== 'M' && status !== 'T')) continue
    const p = flat(file)
    const name = path.posix.basename(p)
    if (name === 'package.json') {
      // the diff status says the file exists at head (A, M, T) and at base (M, T): a failed show there is not "no deps"
      const show = (rev: string): string => {
        const r = git(repo, ['show', `${rev}:${p}`])
        if (r.status !== 0) throw refuse({ error: `long-term-cost: git show ${rev}:${p} failed, so the dependencies of ${p} are unknown: ${r.err}` })
        return r.out
      }
      const before = status === 'A' ? new Map<string, Set<string>>() : depsOf(show(base))
      const after = depsOf(show(head))
      if (before === null || after === null) {
        add(`${p} could not be read as JSON, so its dependencies are unknown`, 'the client must check by hand which dependencies the change adds')
        continue
      }
      const known = allNames(before)
      const later = 'the client carries its updates, its licence and its supply chain'
      for (const dep of [...allNames(after)].filter((x) => !known.has(x)).sort()) add(`a dependency ${dep} added to ${p}`, later)
      // a name already in the file, moved out of devDependencies into a shipped section
      for (const dep of [...allNames(after)].filter((x) => known.has(x)).sort()) {
        const shipped = DEP_KEYS.filter((k) => k !== 'devDependencies')
        if (shipped.some((k) => after.get(k)?.has(dep) === true && before.get(k)?.has(dep) !== true)) add(`a dependency ${dep} moved into dependencies in ${p}`, later)
      }
      continue
    }
    if (status !== 'A') continue
    if (/(^|\/)migrations\//i.test(p)) add(`a migration ${p}`, 'a stored data shape the client must migrate and keep compatible')
    else if (name.toLowerCase().endsWith('.sql')) add(`a new SQL file ${p}`, 'a stored data shape the client must keep compatible')
    else if (name.toLowerCase().endsWith('.schema.json')) add(`a new schema ${p}`, 'a public data shape every reader is bound to')
    else if (name.toLowerCase().startsWith('schema.')) add(`a new schema file ${p}`, 'a stored data shape every reader is bound to')
  }
  return out
}

// ---- inbox reads: the verified fold of inbox.ts, so a resolve row without client proof never counts ----

type Seen = { id: string; ref: string | null; decision: string | null }
function longTermItems(repo: string): Seen[] {
  const out: Seen[] = []
  for (const [id, it] of verifiedItems(repo)) {
    if (it.open.kind !== KIND) continue
    out.push({ id, ref: typeof it.open.ref === 'string' ? it.open.ref : null, decision: it.resolve === null ? null : String(it.resolve.decision) })
  }
  return out
}

const itemOf = (repo: string, id: string): Seen | undefined => longTermItems(repo).find((i) => i.id === id)

// The id of the item for `ref`: an approved one wins, then an open or rejected one; otherwise a new item is escalated.
function raise(repo: string, dir: string, ref: string, line: LtcLine, crews: string[], card: { onYes?: string; onNo?: string } = {}): string {
  const same = longTermItems(repo).filter((i) => i.ref === ref)
  const approved = same.find((i) => i.decision === 'approve')
  if (approved !== undefined) return approved.id
  const rejected = same.find((i) => i.decision === 'reject')
  if (rejected !== undefined) return rejected.id
  // an open item falls through: escalate dedupes on the ref and returns it
  return escalate(repo, dir, { kind: KIND, title: `long-term cost: ${line.what}`, detail: `later: ${line.later}\nreversal: ${line.reversal}`, crews, ref, blocking: true, risk: `${line.later}; to undo it: ${line.reversal}`, ...card }).id
}

function decisionLine(dir: string, text: string): void {
  const p = `${dir}/decisions.md`
  const t = new Date()
  const hm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`
  const old = existsSync(p) ? readFileSync(p, 'utf8') : ''
  appendFileSync(p, `${old === '' || old.endsWith('\n') ? '' : '\n'}- ${hm} | ${text} | none | followed\n`)
}

/** Escalates the costly lines of the designer and checker texts of a plan revision `rev`; writes D/ltc-plan.json. */
export function ltcPlan(repo: string, dir: string, texts: string[], rev: string): { ids: string[] } {
  const sid = sessionOf(dir)
  const ids: string[] = []
  const logged = new Set<string>()
  for (const text of texts) {
    for (const line of ltcLines(text)) {
      if (line.reversal === 'cheap') {
        if (logged.has(line.what)) continue
        logged.add(line.what)
        decisionLine(dir, `long-term cost (cheap to reverse): ${line.what} | later: ${line.later}`)
        continue
      }
      const id = raise(repo, dir, `ltc:${sid}:plan:${rev}:${sha12(line.what)}`, line, [])
      if (!ids.includes(id)) ids.push(id)
    }
  }
  writeJsonAtomic(`${dir}/ltc-plan.json`, { rev, ids })
  return { ids }
}

// D/ltc-plan.json as plan-write left it. A missing, corrupt or non-array file refuses: it never opens a gate.
function ltcPlanFile(dir: string): { rev: string; ids: string[] } {
  const p = `${dir}/ltc-plan.json`
  const bad = (why: string): CliError => refuse({ error: `long-term-cost: ltc-plan.json is ${why}; run plan-write to write it again` })
  if (!existsSync(p)) throw bad('missing')
  let j: unknown
  try {
    j = JSON.parse(readFileSync(p, 'utf8'))
  } catch {
    throw bad('unreadable')
  }
  const ids = isObj(j) ? j.ids : undefined
  if (!Array.isArray(ids)) throw bad('not a list of ids')
  return { rev: isObj(j) && typeof j.rev === 'string' ? j.rev : '', ids: ids.map(String) }
}

/** The ids in D/ltc-plan.json that are open or rejected. A missing, corrupt or non-array plan refuses: it never opens the gate. */
export function ltcPlanGate(repo: string, dir: string): string[] {
  return ltcPlanFile(dir).ids.filter((id) => {
    const it = itemOf(repo, id)
    return it === undefined || it.decision === null || it.decision === 'reject'
  })
}

/** The ids in D/ltc-plan.json the client rejected. */
export function ltcPlanRejected(repo: string, dir: string): string[] {
  return ltcPlanFile(dir).ids.filter((id) => itemOf(repo, id)?.decision === 'reject')
}

const HELD = 'ltc-held.json'
// The next step when a crew's merge waits on long-term-cost items, in the run skill's terms (skills/run/SKILL.md, **Client replies**).
export const ASK_CLIENT = 'ask the client to approve or reject each item as the run skill\'s Client replies says: a question card (AskUserQuestion) while no crew runs, plain words while one does'

/**
 * Unattended plan approval: instead of stopping the run, surface what the plan needs the client for and hold the merges it
 * concerns. `costs` are the plan's open long-term-cost ids (already in the inbox); when `clientTrigger` names why the plan's approval is
 * `client`, one more blocking long-term-cost item is raised for it. `crews` are the crews whose merge waits until every one of those
 * items is approved. Writes D/ltc-held.json as {rev, ids, crews}, tied to the plan revision of D/ltc-plan.json.
 */
export function ltcHoldPlan(repo: string, dir: string, opts: { costs: string[]; clientTrigger: string | null; crews: string[] }): { ids: string[]; crews: string[] } {
  const { rev } = ltcPlanFile(dir)
  const ids = [...opts.costs]
  if (opts.clientTrigger !== null) {
    const line: LtcLine = { what: opts.clientTrigger, later: 'a choice the plan needed you for, such as a new external service, a stored data shape, a broken principle or an open design disagreement', reversal: 'costly' }
    const names = [...new Set(opts.crews)].join(', ')
    const id = raise(repo, dir, `ltc:${sessionOf(dir)}:plan:${rev}:client`, line, opts.crews, {
      onYes: `The built work of ${names} merges at the run's next tick, with no other ask`,
      onNo: `${names} stays unmerged and the run goes to triage with its branches kept`,
    })
    if (!ids.includes(id)) ids.push(id)
  }
  const crews = [...new Set(opts.crews)]
  writeJsonAtomic(`${dir}/${HELD}`, { rev, ids, crews })
  return { ids, crews }
}

// The plan-level ids that hold `slug`'s merge (D/ltc-held.json), or [] when none do. A held file from an older plan revision no longer
// holds; a corrupt one holds every crew, since its ids can't be read (fail closed).
function heldIds(dir: string, slug: string): string[] | { refused: string } {
  const p = `${dir}/${HELD}`
  if (!existsSync(p)) return []
  let j: unknown
  try {
    j = JSON.parse(readFileSync(p, 'utf8'))
  } catch {
    return { refused: `long-term-cost: ${HELD} is unreadable, so the plan's held merges are unknown; the client checks it by hand` }
  }
  if (!isObj(j) || !Array.isArray(j.ids) || !Array.isArray(j.crews)) return { refused: `long-term-cost: ${HELD} is not {rev, ids, crews}, so the plan's held merges are unknown; the client checks it by hand` }
  let rev: string | null = null
  try {
    rev = ltcPlanFile(dir).rev
  } catch {
    rev = null // no readable ltc-plan.json: keep the hold
  }
  if (rev !== null && typeof j.rev === 'string' && j.rev !== rev) return []
  return j.crews.map(String).includes(slug) ? j.ids.map(String) : []
}

/**
 * The `what` of each long-term cost the client approved that bears on `slug`: the crew's own items, the current plan revision's
 * items (D/ltc-plan.json) and the plan-level items that hold the crew (D/ltc-held.json). The crew gate keys an item on the exact
 * `what`, so a later QC that rewords an approved cost would open it again; the QC brief lists these as approved scope instead.
 * An unreadable plan file only leaves its items out: this list never opens a gate.
 */
export function approvedCosts(repo: string, dir: string, slug: string): string[] {
  const crewRef = `ltc:${sessionOf(dir)}:${slug}:`
  let planIds: string[] = []
  try {
    planIds = ltcPlanFile(dir).ids
  } catch {
    planIds = []
  }
  const held = heldIds(dir, slug)
  const ids = new Set([...planIds, ...(Array.isArray(held) ? held : [])])
  const out: string[] = []
  for (const [id, it] of verifiedItems(repo)) {
    if (it.open.kind !== KIND || it.resolve === null || String(it.resolve.decision) !== 'approve') continue
    if (!ids.has(id) && !(typeof it.open.ref === 'string' && it.open.ref.startsWith(crewRef))) continue
    const what = String(it.open.title ?? '').replace(/^long-term cost: /, '').trim()
    if (what !== '' && !out.includes(what)) out.push(what)
  }
  return out
}

/** Escalates a crew's QC lines and triggers; `refused` is set until each item, and each plan-level item that holds the crew (ltcHoldPlan), is resolved approve. */
export function ltcCrewGate(repo: string, dir: string, slug: string, ctx: { qcText: string | null; base: string; head: string }): { refused?: string } {
  const sid = sessionOf(dir)
  let triggers: ReturnType<typeof ltcTriggers>
  try {
    triggers = ltcTriggers(repo, ctx.base, ctx.head)
  } catch (e) {
    if (e instanceof CliError) return { refused: String(e.body.error ?? e.message) }
    throw e
  }
  const lines = [...(ctx.qcText === null ? [] : ltcLines(ctx.qcText).filter((l) => l.reversal !== 'cheap')), ...triggers]
  const held = heldIds(dir, slug)
  if (!Array.isArray(held)) return held
  const ids: string[] = [...held]
  for (const line of lines) {
    const id = raise(repo, dir, `ltc:${sid}:${slug}:${sha12(line.what)}`, line, [slug])
    if (!ids.includes(id)) ids.push(id)
  }
  const pending = ids.filter((id) => itemOf(repo, id)?.decision !== 'approve')
  // the ids lead the text (the retro and tests read the first one); the tail names the PM's next step in the run skill's own terms
  return pending.length === 0 ? {} : { refused: `long-term-cost: ${pending.join(', ')}; ${ASK_CLIENT}` }
}
