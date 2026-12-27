// The text report of a typed QC answer, alone in a module with no import. A QC of a Workflow run answers through a schema
// (workflows-src/stage/qc.js qcSchema): the model writes each fact once, as a field, and code renders the text report the merge
// gate, the hooks, the retro and the UI read. The stage script renders it for its own use (qcReportText in the same stage module)
// and cannot import this file, so the two are held equal by tests/qc-typed-report.check.ts. Keep them in step: same rules, same bytes.

type Obj = Record<string, unknown>

const CAUSE_NAMES = ['', 'broken behaviour', 'security', 'data loss', 'missed goal', 'work outside the goal', 'written rule']
const SCOPES: readonly unknown[] = ['prior', 'fix diff', 'untouched']
const REVERSALS: readonly unknown[] = ['cheap', 'costly', 'irreversible']
const SHA = /^[0-9a-f]{40}$/

const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
// a field that renders on one line: every line break (LINE_BREAK) and every run of whitespace is one space, and a backtick is a single quote (the field may sit in backticks)
const line = (v: unknown): string => (typeof v === 'string' ? v : '').replace(LINE_BREAK, ' ').replace(/\s+/g, ' ').trim()
const tick = (v: unknown): string => line(v).replace(/`/g, "'")
// A line of free text never reads as a line a gate looks for: a heading, or the verdict, Head, Patch or long-term-cost line behind
// the list marks and markup a reader skips. A backslash before it keeps the words and breaks every reader's match, wherever the line lands.
const HEADING = /^(\s*)(#{1,6}(?:\s|$))/
const GATE_WORD = /^(\s*(?:(?:[-*+>]|\d+[.)])\s*)*[*_`]*)((?:VERDICT|Head|Patch)[*_`]*\s*:|LONG-TERM-COST)/
const plain = (l: string): string => l.replace(HEADING, '$1\\$2').replace(GATE_WORD, '$1\\$2')
// a line that the long-term cost guard would read as a cost line (bin/guard.ts LINE_RE), and a cost name it would read as "none"
const COST_LINE = /^\s*(?:(?:[-*+>]|\d+[.)])\s*)*[*_`]*LONG-TERM-COST[*_`]*\s*:/
const NONE_WORD = /^[*_`\s]*(?:none|n\/a)(?![a-z0-9])/i
// The lines of a free-text field, the one place that says what a line is: the validator and the renderer both read a field through
// it, so they cannot disagree. Every character some reader breaks a line at is one "\n" here: CR, LF, the line and paragraph
// separators a multiline regex stops at, and the vertical tab, form feed, file to unit separators and next-line other splitters use.
const LINE_BREAK = /\r\n?|[\v\f\x1c-\x1e\x85\u2028\u2029]/g
const linesOf = (v: unknown): string[] => (typeof v === 'string' ? v : '').replace(LINE_BREAK, '\n').trim().split('\n').map((l) => l.replace(/\s+$/, ''))
// true when a line of the field is one the cost guard would read as a cost line
const holdsCostLine = (v: unknown): boolean => linesOf(v).some((l) => COST_LINE.test(l))
// a free-text field as rendered lines: each line made plain, and a code fence left open is closed, so no field can swallow the lines
// after it. Only the first line is ever written at column 0, after text the renderer chose.
function block(v: unknown): string[] {
  const lines = linesOf(v).map(plain)
  let open = false
  for (const l of lines) if (/^\s*(```|~~~)/.test(l)) open = !open
  if (open) lines.push('```')
  return lines
}
const item = (lead: string, v: unknown): string[] => {
  const [first, ...rest] = block(v)
  return [`${lead}${first}`.replace(/\s+$/, ''), ...rest.map((l) => (l === '' ? '' : `  ${l}`))]
}

// The auxiliary fields of an answer (prior, notes, followUps, longTermCosts, capturesRead): what is wrong with them, the prior
// entries and the costs that are well formed, and what the report says of each entry it drops or does not read as written.
function aux(a: Obj): { problems: string[]; said: string[]; prior: Obj[]; costs: Obj[] } {
  const problems: string[] = []
  const said: string[] = []
  const bad = (why: string, say: string): void => { problems.push(why); said.push(`- (the stage ${say})`) }
  for (const k of ['prior', 'notes', 'followUps', 'longTermCosts', 'capturesRead']) if (a[k] !== undefined && !Array.isArray(a[k])) bad(`its ${k} are not a list`, `dropped a malformed ${k} field`)
  const prior: Obj[] = []
  for (const [i, p] of list(a.prior).entries()) {
    const n = `prior finding ${i + 1}`
    const why = !isObj(p) ? `${n} is not an object` : p.state !== 'CLOSED' && p.state !== 'OPEN' ? `${n} is neither CLOSED nor OPEN` : !Number.isInteger(p.cause) || (p.cause as number) < 1 || (p.cause as number) > 6 ? `${n} names no cause 1 to 6` : null
    if (why !== null) bad(why, 'dropped a malformed prior entry')
    else prior.push(p as Obj)
  }
  // a long-term cost is written from its field alone, and the merge waits on it: one the cost guard would not read as a cost is malformed
  const costs: Obj[] = []
  for (const [i, c] of list(a.longTermCosts).entries()) {
    const n = `long-term cost ${i + 1}`
    const why = !isObj(c) ? `${n} is not an object` : line(c.what) === '' ? `${n} names no cost` : NONE_WORD.test(line(c.what)) ? `${n} begins with "none" or "n/a", which reads as no cost: a change that adds no long-term cost has an empty longTermCosts list` : !REVERSALS.includes(c.reversal) ? `${n} has a reversal that is not cheap, costly or irreversible` : null
    if (why !== null) bad(why, 'dropped a malformed longTermCosts entry')
    else costs.push(c as Obj)
  }
  // a cost the QC states in a note or a follow-up must be in longTermCosts, or it would be lost: the renderer makes such a line plain
  for (const [k, name] of [['notes', 'note'], ['followUps', 'follow-up']] as const) {
    for (const [i, t] of list(a[k]).entries()) if (holdsCostLine(t)) bad(`${name} ${i + 1} holds a LONG-TERM-COST line: a long-term cost goes in longTermCosts, where the merge gate reads it`, `escaped a cost line in a ${k} entry`)
  }
  return { problems, said, prior, costs }
}

/** Why a typed QC answer is not a verdict, or null when it is one. The rules hold for every QC round. A FAIL whose verdict, head,
 * patch and findings are well formed is always a verdict: no rule about another field can lose its findings. */
export function qcAnswerProblem(a: unknown): string | null {
  if (!isObj(a)) return 'it is not an object'
  if (a.verdict !== 'PASS' && a.verdict !== 'FAIL') return 'its verdict is neither PASS nor FAIL'
  if (typeof a.head !== 'string' || !SHA.test(a.head)) return 'its head is not 40 lowercase hex digits'
  if (typeof a.patch !== 'string' || (a.patch !== '' && !SHA.test(a.patch))) return 'its patch is neither 40 lowercase hex digits nor empty'
  if (!Array.isArray(a.findings)) return 'its findings are not a list'
  for (const [i, f] of a.findings.entries()) {
    const n = `finding ${i + 1}`
    if (!isObj(f)) return `${n} is not an object`
    if (!Number.isInteger(f.cause) || (f.cause as number) < 1 || (f.cause as number) > 6) return `${n} names no cause 1 to 6`
    if (f.scope !== undefined && !SCOPES.includes(f.scope)) return `${n} has a scope that is not prior, fix diff or untouched`
    if (line(f.title) === '') return `${n} has no title`
    if (tick(f.file) === '' && tick(f.at) === '') return `${n} cites nothing: it needs a file, or the contract Requirement it misses`
    if (block(f.evidence).join('') === '') return `${n} has no evidence`
  }
  if (a.verdict === 'PASS' && a.findings.length) return 'it rules PASS and lists findings: a PASS has none, and what does not fail the crew goes in notes'
  // The rest of the answer is auxiliary. What is wrong there voids a PASS, which is only as good as all it says, and never a FAIL:
  // its findings stand, and the report drops the bad entry and says so (qcReportText).
  if (a.verdict !== 'PASS') return null
  const x = aux(a)
  if (x.problems.length) return x.problems[0] as string
  // a finding the fix round got and left open still fails the crew (cause 6 is closed after the first round), so a PASS cannot hold one
  for (const [i, p] of x.prior.entries()) if (p.state === 'OPEN' && p.cause !== 6) return `it rules PASS and leaves prior finding ${i + 1} OPEN: an open finding of cause 1 to 5 fails the crew, so write it in findings with scope prior, or rule it CLOSED with the hunk that closes it`
  // The renderer makes a cost line in the proof or in prior evidence plain, so the cost guard does not read it. On a PASS such a
  // line may be the one place the QC wrote a cost, and a named cheap cost beside it would hide it: the merge would not wait for
  // the client. So a PASS holds no such line at all, whatever longTermCosts names: it is no verdict.
  {
    const where = holdsCostLine(a.proof) ? 'its proof' : x.prior.map((p, i) => (holdsCostLine(p.evidence) || holdsCostLine(p.finding) ? `prior finding ${i + 1}` : '')).find((w) => w !== '')
    if (where) return `${where} holds a LONG-TERM-COST line: name each long-term cost in longTermCosts, where the merge gate reads it, and quote no such line in the proof or the prior findings of a PASS`
  }
  return null
}

// one finding as the list item of the text report: the label the text readers know, then what it cites, its title and its evidence
function findingText(f: Obj): string {
  const label = `Cause ${f.cause as number}, ${CAUSE_NAMES[f.cause as number]}${f.trustPath === true ? ', trust path' : ''}${SCOPES.includes(f.scope) ? ` (${f.scope as string})` : ''}.`
  const rule = f.cause === 6 && line(f.rule) !== '' ? `"${line(f.rule)}" ` : ''
  const cites = [tick(f.file), tick(f.at)].filter((x) => x !== '').map((x) => `\`${x}\``).join(' ')
  return [`- **${label}** ${rule}${cites}: ${line(f.title)}`, ...block(f.evidence).map((l) => (l === '' ? '' : `  ${l}`))].join('\n')
}

/** The text report of a typed QC answer, or undefined when the answer is no verdict (qcAnswerProblem). The gate reads the verdict
 * line, the Head and Patch lines and the LONG-TERM-COST lines from this text, and each is written here from one field. */
export function qcReportText(a: unknown): string | undefined {
  if (!isObj(a) || qcAnswerProblem(a) !== null) return undefined
  const findings = a.findings as Obj[]
  const out = [`VERDICT: ${a.verdict as string}`, '', '## Proof checked', `Head: ${a.head as string}`, ...(a.patch ? [`Patch: ${a.patch as string}`] : [])]
  if (block(a.proof).join('') !== '') out.push(...item('Checked: ', a.proof))
  const x = aux(a)
  const prior = x.prior
  if (prior.length) out.push('', '## Prior findings', ...prior.flatMap((p) => item(`- ${p.state === 'CLOSED' ? 'CLOSED' : 'OPEN'}: ${line(p.finding)}${block(p.evidence).join('') !== '' ? '. ' : ''}`, p.evidence)))
  out.push('', '## Findings', ...(findings.length ? findings.map(findingText) : ['None.']))
  const notes = [...list(a.notes).filter((n) => block(n).join('') !== '').flatMap((n) => item('- ', n)), ...x.said]
  const follow = list(a.followUps).filter((n) => line(n) !== '').map((n) => `- FOLLOW-UP: ${line(n)}`)
  const costs = x.costs.map((c) => `LONG-TERM-COST: ${line(c.what).replace(/\|/g, '/')} | later: ${line(c.later).replace(/\|/g, '/')} | reversal: ${c.reversal as string}`)
  out.push('', '## Notes', ...(notes.length || follow.length ? [...notes, ...follow] : costs.length ? [] : ['None.']), ...(costs.length ? [...(notes.length || follow.length ? [''] : []), ...costs] : []))
  const captures = list(a.capturesRead).map(tick).filter((n) => n !== '')
  if (captures.length) out.push('', '## Live captures read', ...captures.map((n) => `- ${n}`))
  return `${out.join('\n')}\n`
}

/** The text a workflow agent's journal result files as its report. A QC's object result is its typed answer and nothing else: it is
 * rendered when it is a verdict, and filed as JSON (no verdict line, so every gate refuses it) when it is not. A `report` field of
 * a QC answer is never trusted: the model could write one that says something its fields do not. */
export function resultText(r: unknown, role: string | undefined): string | undefined {
  if (typeof r === 'string') return r
  if (role === 'qc' && isObj(r)) return qcReportText(r) ?? JSON.stringify(r)
  if (isObj(r) && typeof r.report === 'string') return r.report
  return r === undefined ? undefined : JSON.stringify(r)
}
