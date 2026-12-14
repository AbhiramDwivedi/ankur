// Leaf module: reading a crew's goal file. The goal file is the one home of the crew's acceptance command; plan.json's
// acceptanceTest is only the fallback for a goal file with no `## Acceptance test` section. Imports no sibling and never factory.ts.

// A goal file's `## Heading` sections as {heading: text}; the text before the first heading is under "".
export function goalSections(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  let key = ''
  let buf: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^## (.+?)\s*$/.exec(line)
    if (m) {
      out[key] = buf.join('\n').trim()
      key = m[1]
      buf = []
    } else buf.push(line)
  }
  out[key] = buf.join('\n').trim()
  return out
}

// The bodies of the fenced code blocks (``` or ~~~) in a text, in order. An unclosed fence runs to the end.
function fencedBlocks(text: string): string[] {
  const blocks: string[] = []
  let fence = ''
  let buf: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (fence === '') {
      if (m) {
        fence = m[1]
        buf = []
      }
    } else if (m && m[1][0] === fence[0] && m[1].length >= fence.length && line.trim() === m[1]) {
      blocks.push(buf.join('\n'))
      fence = ''
    } else buf.push(line)
  }
  if (fence !== '') blocks.push(buf.join('\n'))
  return blocks
}

// The acceptance command a goal file holds: the body of the one fenced code block under `## Acceptance test`. undefined when the
// goal file has no such section (the caller falls back to plan.json); `{ error }` when the section holds no block or more than one,
// or an empty one. Prose is never read as a command.
export function acceptanceCommand(goalText: string): string | undefined | { error: string } {
  const section = goalSections(goalText)['Acceptance test']
  if (section === undefined) return undefined
  const blocks = fencedBlocks(section)
  if (blocks.length !== 1) return { error: `the "## Acceptance test" section must hold exactly one fenced code block, found ${blocks.length}` }
  const command = blocks[0].trim()
  if (command === '') return { error: 'the "## Acceptance test" fenced code block is empty' }
  return command
}

// A goal file with `command` as the fenced block under `## Acceptance test`, the designer's other text kept. A file that already
// yields a command is returned unchanged; a section with no usable block is replaced; a file with no section gets one appended.
export function withAcceptanceTest(goalText: string, command: string): string {
  if (typeof acceptanceCommand(goalText) === 'string') return goalText
  const body = command.trim()
  let fence = '```'
  while (body.includes(fence)) fence += '`'
  const block = `## Acceptance test\n\n${fence}sh\n${body}\n${fence}\n`
  const lines = goalText.split(/\r?\n/)
  const start = lines.findIndex(l => /^## Acceptance test\s*$/.test(l))
  if (start < 0) return `${goalText.replace(/\s+$/, '')}\n\n${block}`
  let end = lines.findIndex((l, i) => i > start && /^## /.test(l))
  if (end < 0) end = lines.length
  const before = lines.slice(0, start).join('\n')
  const after = lines.slice(end).join('\n')
  return `${before}${before === '' ? '' : '\n'}${block}${after === '' ? '' : `\n${after}`}`.replace(/\n*$/, '\n')
}

// A crew's contract, the `## Contract` section the design engineer writes at plan time so the builder and QC work to one bar.
// Each line is a "- " item with a label: `Requirement: <what must hold> | Test: <the acceptance-test title or assertion that
// proves it>`, `Docs: <a feature-map entry, doc or rule file the crew must update>` (or `Docs: none`) and `Trust path: <path>`.
// Items may be "- ", "* " or "1. "; bold markers are dropped and "Tests:" reads as "Test:". undefined when the goal file has
// no such section; `{ error }` when the section holds no item, no Requirement, no Docs line, a Requirement with no Test, or
// an item with another label.
// Whether QC judges a crew, so it needs a contract: every crew of a plan before version 4, a crew with no process or a full
// one, and a lean crew with qc true (a solo crew, and a lean crew without qc, has no QC). plan-check and start share it.
export const qcJudges = (planVersion: unknown, c: { process?: unknown; qc?: unknown }): boolean =>
  planVersion !== 4 || c.process === undefined || c.process === 'full' || (c.process === 'lean' && c.qc === true)
// The goal-file text of a plan.json crew's `contract` lines (each one item, with or without its "- "), or '' when it has none
export const contractTextOf = (lines: unknown): string =>
  Array.isArray(lines) ? lines.filter((l) => typeof l === 'string' && l.trim() !== '').map((l) => `- ${String(l).trim().replace(/^-\s+/, '')}`).join('\n') : ''
export type Contract = { requirements: { text: string; test: string }[]; docs: string[]; trust: string[] }
const CONTRACT_LABELS = ['Requirement', 'Docs', 'Trust path'] as const
// an item that starts with the word "none" (any case, with any reason after it) stands for no doc or no trust path
const NONE = /^none\b/i
export function contractOf(goalText: string): Contract | undefined | { error: string } {
  const section = goalSections(goalText).Contract
  if (section === undefined) return undefined
  // a top-level item is "- ", "* " or "1. " at the margin; an indented item, or a plain line after an item, continues
  // the item before it; a "### " subhead and plain lines before the first item are commentary, so a model's usual
  // variations parse and only a line that would lose meaning is refused
  const items: string[] = []
  for (const line of section.split(/\r?\n/)) {
    const t = line.trim()
    if (t === '' || /^#{3,}\s/.test(t)) continue
    if (/^(?:[-*]|\d+[.)])\s+/.test(line)) items.push(line.replace(/^(?:[-*]|\d+[.)])\s+/, '').trim())
    else if (items.length > 0) items[items.length - 1] += ` ${t.replace(/^(?:[-*]|\d+[.)])\s+/, '')}`
  }
  if (items.length === 0) return { error: 'the "## Contract" section holds no "- " item; give each requirement the crew serves its own "- Requirement: ... | Test: ..." line and add a "- Docs:" line' }
  const out: Contract = { requirements: [], docs: [], trust: [] }
  let docsLine = false
  for (const raw of items) {
    const item = raw.replace(/\*\*/g, '').trim()
    const m = /^(Requirement|Docs|Trust paths?)\s*:\s*(.*)$/i.exec(item)
    if (!m) return { error: `the "## Contract" item "${raw}" has no label; start it with ${CONTRACT_LABELS.map((l) => `${l}:`).join(', ')}` }
    const label = (/^trust/i.test(m[1] as string) ? 'Trust path' : CONTRACT_LABELS.find((l) => l.toLowerCase() === (m[1] as string).toLowerCase())) as (typeof CONTRACT_LABELS)[number]
    const body = (m[2] as string).trim()
    if (label === 'Requirement') {
      const parts = /^(.*?)\s*\|\s*Tests?\s*:\s*(.*)$/i.exec(body)
      if (!parts || (parts[1] as string).trim() === '' || (parts[2] as string).trim() === '') return { error: `the "## Contract" requirement "${body}" names no test; write it as "Requirement: <what must hold> | Test: <the acceptance-test title or assertion that proves it>"` }
      out.requirements.push({ text: (parts[1] as string).trim(), test: (parts[2] as string).trim() })
    } else if (body === '') return { error: `the "## Contract" item "${label}:" is empty; write ${label === 'Docs' ? '"Docs: none" when the crew changes no doc' : '"Trust path: none", or leave the line out, when the crew touches no trust path'}` }
    else if (label === 'Docs') { docsLine = true; if (!NONE.test(body)) out.docs.push(body) }
    else if (!NONE.test(body)) out.trust.push(body)
  }
  if (out.requirements.length === 0) return { error: 'the "## Contract" section names no requirement; give each requirement the crew serves its own "- Requirement: ... | Test: ..." line' }
  if (!docsLine) return { error: 'the "## Contract" section has no "- Docs:" line; name each doc or feature-map entry the crew must update, or write "- Docs: none"' }
  return out
}
