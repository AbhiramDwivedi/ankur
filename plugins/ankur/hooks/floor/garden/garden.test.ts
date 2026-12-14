// The garden's picture: what each crew draws as, where it stands, and that a frame fits what the terminal takes.
import { describe, expect, test } from 'claude-code/testing'
import type { CrewView, FloorView, MemberView } from '../types.ts'
import { base64 } from './canvas.ts'
import { MAX_PIXELS, frameOf, pixelsOf } from './frame.ts'
import { family, gardenOf, growthOf, paint, phaseOf } from './scene.ts'

const member = (type: string, model: string, state: string): MemberView => ({ name: type, type, model, effort: null, state, detail: null })
const crew = (slug: string, stage: number | null, status: CrewView['status'], more: Partial<CrewView> = {}): CrewView => ({
  slug, stage, status, goal: null, estAgents: 2, members: [], qc: null, counts: { work: 0, qc: 0, runner: 0, retry: 0 },
  latest: null, latestTs: null, stuck: null, ...more,
})
const run = (crews: CrewView[], more: Partial<FloorView> = {}): FloorView => ({
  source: 'fixture', dir: '/run', goal: 'goal', loadedAt: 1, eventLines: 0, finishedAt: null, approvedAt: null, crews, needs: [],
  decisions: [], adrs: [], diagrams: [], cost: null, newestEventAt: null, error: null, ...more,
})
const SAMPLE = run([
  crew('a', 0, 'merged', { qc: 'PASS' }),
  crew('b', 1, 'running', { qc: 'PASS' }),
  crew('c', 1, 'running', { stuck: { kind: 'stalled', minutes: 17, detail: 'waits', agent: 'builder' } }),
  crew('d', 1, 'running', { qc: 'FAIL' }),
  crew('e', 2, 'planned'),
  crew('f', 2, 'dropped'),
])

describe('garden', () => {
  test('each crew draws as its state', async () => {
    expect(SAMPLE.crews.map(phaseOf)).toEqual(['bloom', 'bud', 'frozen', 'red', 'seed', 'composted'])
    expect(phaseOf(crew('g', 1, 'running'))).toBe('growing')
  })

  test('a shoot grows with the agents that reported, and leaves take their model', async () => {
    const c = crew('g', 1, 'running', { estAgents: 4, members: [
      member('ankur:project-manager', 'claude-opus-5-5', 'working'),
      member('ankur:builder', 'claude-sonnet-5-5', 'reported'), member('ankur:tester', 'claude-haiku-5-5', 'working'),
    ] })
    expect(growthOf(c)).toBe(0.25)
    expect(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'gpt', null].map(family)).toEqual(['opus', 'sonnet', 'haiku', 'other', null])
  })

  test('stages climb left to right and every plant sits in its own slot', async () => {
    const g = gardenOf(SAMPLE)
    expect(g.stages.map(s => s.stage)).toEqual([0, 1, 2])
    for (let i = 1; i < g.stages.length; i++) {
      expect(Math.abs(g.stages[i].x0 - g.stages[i - 1].x1)).toBeLessThan(1e-6)
      expect(g.stages[i].ground).toBeLessThan(g.stages[i - 1].ground)
    }
    for (const p of g.plants) expect(p.x0 < p.x && p.x < p.x1).toBe(true)
    expect(g.stages.map(s => s.state)).toEqual(['bloom', 'growing', 'growing'])
    expect(Math.abs(g.progress - 2 / 6)).toBeLessThan(1e-6)
    expect(g.done).toBe(false)
  })

  test('the run is done once every crew merged or was dropped', async () => {
    expect(gardenOf(run([crew('a', 0, 'merged'), crew('b', 0, 'dropped')])).done).toBe(true)
  })

  test('a crew a need names gets a lantern', async () => {
    const v = run([crew('a', 0, 'running'), crew('b', 0, 'running')], {
      needs: [{ id: '1', kind: 'question', title: 'q', session: 's', onYes: '', onNo: '', detail: '', ref: 'b' }],
    })
    expect(gardenOf(v).plants.map(p => p.lantern)).toEqual([false, true])
  })

  test('a frame fits what an Image takes, and cells fill the Raster', async () => {
    const g = gardenOf(SAMPLE)
    const size = { columns: 300, rows: 22 }
    const { w, h } = pixelsOf(size)
    expect(w * h).toBeLessThanOrEqual(MAX_PIXELS)
    const img = frameOf(g, size, 'image', { t: 1 })
    expect(img.kind).toBe('image')
    if (img.kind === 'image') expect(img.rgba.length).toBe(Math.ceil((w * h * 4) / 3) * 4)
    const cells = frameOf(g, { columns: 40, rows: 10 }, 'cells', { t: 1 })
    if (cells.kind === 'cells') expect(cells.cells.length).toBe(Math.ceil((40 * 10 * 12) / 3) * 4)
  })

  test('the sky lightens toward dawn as crews merge', async () => {
    const top = (v: FloorView) => { const c = paint(gardenOf(v), 40, 40, { t: 0 }); return c.px[0] + c.px[1] + c.px[2] }
    expect(top(run([crew('a', 0, 'merged'), crew('b', 0, 'merged')]))).toBeGreaterThan(top(run([crew('a', 0, 'planned'), crew('b', 0, 'planned')])))
  })

  test('base64 matches the standard encoding', async () => {
    expect(base64(new Uint8Array([77, 97, 110]))).toBe('TWFu')
    expect(base64(new Uint8Array([77, 97]))).toBe('TWE=')
    expect(base64(new Uint8Array([77]))).toBe('TQ==')
  })
})
