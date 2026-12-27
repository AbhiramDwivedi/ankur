// How many test workers a machine has memory for, before a suite starts. Test runners start one worker per core and never look at free
// memory: on a 12-core machine with 4 GB free that is 11 workers, and an unrelated test times out. Every cap is an environment
// variable the runner reads itself, so the project's command stays as it is. Never imports factory.ts.
import { spawnSync } from 'node:child_process'
import { sample } from '../../resources/index.ts'
import type { Sample } from '../../resources/index.ts'

type Env = Record<string, string | undefined>

export const WORKER_MB = 1024 // what one worker of a typical suite takes, its helpers included
export const RESERVE_MB = 1024 // left for the machine

// The cap, or null when there is memory for a worker on every core but one, which is what the runners start by themselves.
export function workerCap(s: Pick<Sample, 'freeMB'>, cpus: number): number | null {
  const fit = Math.max(1, Math.floor((s.freeMB - RESERVE_MB) / WORKER_MB))
  return fit < cpus - 1 ? fit : null
}

// Each runner that takes its default from the core count and reads a variable. CTEST_PARALLEL_LEVEL and its like are left out: those
// runners start one job by default, so setting them would add load.
// Vitest 4 reads the first, 1 to 3 the other two.
const VITEST = ['VITEST_MAX_WORKERS', 'VITEST_MAX_THREADS', 'VITEST_MAX_FORKS']
const VARS = [...VITEST, 'PYTEST_XDIST_AUTO_NUM_WORKERS', 'RUST_TEST_THREADS', 'CARGO_BUILD_JOBS', 'GOMAXPROCS']
// A project script can read this one, for a runner with no variable of its own (jest --maxWorkers, playwright --workers).
export const CAP_VAR = 'ANKUR_TEST_WORKERS'

// Vitest lets its variables win over the config, so a project that already limits its workers keeps its own limit.
function limitsVitest(cwd: string): boolean {
  const r = spawnSync('git', ['grep', '-qE', '(max|min)(Workers|Threads|Forks)|singleThread|singleFork|fileParallelism|no-file-parallelism', '--', ':(glob)**/vite*.config.*', ':(glob)**/vitest.*', ':(glob)**/package.json'], { cwd, windowsHide: true })
  return r.status !== 1 // 1 is git's "no match"; anything else is unknown, and unknown is left alone
}

export type Cap = { workers: number; freeMB: number; cpus: number; vars: string[] }

// The variables to add for a command that runs tests in `cwd`, and what to say about it; undefined when no cap is needed, one was
// already set for this command, or memory cannot be read. A variable the client set is never changed.
export function capEnv(cwd: string, env: Env = process.env, read: () => Sample = () => sample()): { env: Record<string, string>; cap: Cap } | undefined {
  if (env[CAP_VAR] !== undefined) return undefined
  let s: Sample
  try {
    s = read()
  } catch {
    return undefined
  }
  if (typeof s.cpus !== 'number' || !(s.cpus > 0)) return undefined
  const n = workerCap(s, s.cpus)
  if (n === null) return undefined
  const vars = VARS.filter((v) => env[v] === undefined && !(VITEST.includes(v) && limitsVitest(cwd)))
  return { env: Object.fromEntries([...vars, CAP_VAR].map((v) => [v, String(n)])), cap: { workers: n, freeMB: s.freeMB, cpus: s.cpus, vars } }
}

export const capNote = (c: Cap): string => `test workers capped at ${c.workers}: ${c.freeMB} MB free, ${c.cpus} cores`
