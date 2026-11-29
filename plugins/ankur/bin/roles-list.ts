// The roles a direct crew's `<slug>-<role>` agent name may end in, alone in a module with no import so the hooks module (relative files and
// "claude-code" only) can use it. It is the one source: tests/direct-spawns-roles.check.ts asserts it equals the keys of workflows/roles.json
// plus `rca`, the escalation-ladder agent `<crew>-rca`, `<crew>-rca-2` (agents/project-manager.md), so the two cannot drift.
export const DIRECT_ROLES: ReadonlySet<string> = new Set([
  'designer', 'checker', 'planner', 'tester', 'builder', 'resolver', 'writer', 'rca', 'stress', 'qc', 'runner', 'ux', 'po',
])
