// The words a run before its crews shows (FloorView.setup): the stage and how long the run has gone, the question cards waiting on the
// client, and each ankur agent the main session runs outside every crew. Pure, so node tests read it; view/setup.tsx draws it.
import type { FloorView, SetupView } from './types.ts'
import { TEXT } from './text.ts'

export interface SetupLine { key: string; text: string; tone: 'attention' | 'dim' | null }

const two = (n: number) => String(n).padStart(2, '0')
// The local HH:MM of an ISO time, as the dashboard writes times.
export const hhmm = (iso: string): string => { const t = new Date(iso); return `${two(t.getHours())}:${two(t.getMinutes())}` }

// An agent type in words: `ankur:design-engineer` reads design engineer; the model follows in brackets.
export function agentType(type: string, model: string | null): string {
  const words = type.replace(/^[a-z0-9-]+:/, '').replace(/-/g, ' ')
  return model === null ? words : `${words} (${model})`
}

// Whole minutes from the run's start to the read that built the view, in the dashboard's words; null without a start.
export function setupElapsed(s: SetupView, loadedAt: number): string | null {
  if (s.startedAt === null) return null
  const ms = loadedAt - Date.parse(s.startedAt)
  if (!(ms >= 0)) return null
  const min = Math.floor(ms / 60_000)
  return TEXT.dashboard.elapsed(Math.floor(min / 60), min % 60)
}

// The setup a view shows, or null: only a run with no crews yet, or a plan not yet approved, shows one.
export const setupOf = (v: FloorView): SetupView | null => (v.source === 'run' && v.finishedAt === null ? v.setup ?? null : null)

// The stage in a few words, for the band and the dashboard's head.
export const setupStage = (s: SetupView): string => TEXT.setup.stage[s.stage]

// Every line the pane shows for a run's setup, in order. `withCrews`: the plan's crews show beside it, so no line says they come later.
export function setupLines(s: SetupView, loadedAt: number, withCrews = false): SetupLine[] {
  const lines: SetupLine[] = [{ key: 'head', text: TEXT.setup.head(setupStage(s), setupElapsed(s, loadedAt)), tone: null }]
  if (s.asking !== null) lines.push({ key: 'asking', text: TEXT.setup.asking(s.asking.questions, hhmm(s.asking.since)), tone: 'attention' })
  for (const [i, a] of s.agents.entries()) lines.push({ key: `agent${i}`, text: TEXT.setup.agent(agentType(a.type, a.model), a.title, hhmm(a.since)), tone: null })
  if (s.agents.length === 0 && s.asking === null) lines.push({ key: 'idle', text: TEXT.setup.noAgent, tone: 'dim' })
  if (!withCrews) lines.push({ key: 'later', text: TEXT.setup.crewsLater, tone: 'dim' })
  return lines
}
