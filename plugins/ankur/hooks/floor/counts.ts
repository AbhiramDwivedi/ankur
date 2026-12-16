// A crew's counts for the floor's views. Pure: no elements, so a node check imports it.
import type { CrewView } from './types.ts'

// A crew's agents, QC rounds, check runs and retries, counted once for every view that shows them. A QC round is QC on new code: the
// reducer counts it by spawn order (counts.rounds), so a QC engineer re-asked on the same code, or retried for want of a verdict, is a
// retry and not a round. The loader counts a QC engineer named `-2` or later as a retry, and one named without a number as QC, so the
// QC engineers past the rounds are the ones counted as retries. With no rounds from the reducer, each QC engineer is a round.
export function crewCounts(c: CrewView): { agents: number; qc: number; checks: number; retries: number; spawned: number } {
  const n = c.counts
  const qcMembers = c.members.filter(m => m.type === 'ankur:qc-engineer').length
  const spawned = n.work + n.retry + n.qc + n.runner
  if (n.rounds !== undefined && qcMembers > 0) {
    const qc = Math.max(1, Math.min(n.rounds, qcMembers))
    const retries = Math.max(0, n.retry + n.qc - qc)
    return { agents: n.work + retries, qc, checks: n.runner, retries, spawned }
  }
  const qc = Math.max(qcMembers, n.qc)
  const asRetry = Math.max(0, qc - n.qc)
  const retries = Math.max(0, n.retry - asRetry)
  return { agents: n.work + retries, qc, checks: n.runner, retries, spawned }
}
