// The one rule for the end of a run, pure so the hooks module (relative imports only) and bin code share it: bin/inbox.ts
// (engineCloseFails), the factory's close at run end and the factory floor (hooks/floor/load.ts) all read it here.
// Imports nothing.

/** A run is finished when its plan has crews and every one is merged or dropped (the rule retro/runs.ts counts with). */
export function runFinished(plan: unknown): boolean {
  const crews = (plan as { crews?: unknown } | null)?.crews
  if (!Array.isArray(crews) || crews.length === 0) return false
  return crews.every((c: { status?: unknown } | null) => c?.status === 'merged' || c?.status === 'dropped')
}

/**
 * Why an engine `resolve` row does not close an item, or '' when it does. It counts only when the item is non-blocking, the decision
 * is a dismiss, the row names the item's own session, the plan of that session is finished, the row is not older than the plan's last
 * write (the last merge or drop), and the item was opened before that write (while the run was live): an item raised after the run
 * ended, such as the push-pr the PM raises last, stays open for the client.
 */
export function engineCloseCounts(a: {
  plan: unknown
  planMtimeMs: number
  item: { blocking: boolean; session: unknown; openTs: unknown }
  row: { decision?: unknown; session?: unknown; ts?: unknown }
}): string {
  const { plan, item, row } = a
  if (item.blocking) return 'a blocking item is closed by the client, not by the engine'
  if (row.decision !== 'dismiss') return 'the engine only dismisses an item'
  if (row.session !== item.session) return "the engine closes only its own session's item"
  if (!runFinished(plan)) return 'the run is still going: a crew of its plan is neither merged nor dropped'
  const wrote = Math.floor(a.planMtimeMs)
  if (!Number.isFinite(wrote)) return 'the plan has no readable write time'
  const at = Date.parse(String(row.ts))
  if (!Number.isFinite(at) || at < wrote) return 'the row is older than the last merge of the run'
  const opened = Date.parse(String(item.openTs))
  if (!Number.isFinite(opened) || opened >= wrote) return 'the item was opened after the run ended, so only the client closes it'
  return ''
}
