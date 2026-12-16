// Where a session's ankur files live, and the workspace pick. Pure, with no import at all, so the gate hooks, the floor and the
// factory CLI (bin/factory/workspace.ts) share one rule.
//
// A workspace is a folder that is not a git repo but holds checked-out repos (and maybe other files), where a person starts
// Claude Code and lets the session choose which repo to work on. A run there works in exactly one of those repos: the session
// records its pick in its own home-fallback ankur dir, `<home>/.claude/ankur/<session id>/workspace.json`, and from then on
// every hook treats the picked repo as the session's repo. Nothing is written into the workspace folder itself.

// A session id or agent name made safe for one path segment.
export function safeName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+|\.{2,}/g, '-').replace(/-{2,}/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 100)
  return cleaned === '' ? 'agent' : cleaned
}

// Forward slashes, no trailing slash; a root keeps its slash ('/', 'C:/'), so a root path never turns into '' or 'C:'.
const slashedPath = (p: string): string => {
  const s = p.replace(/\\/g, '/')
  const t = s.replace(/\/+$/, '')
  if (t === '' && s.startsWith('/')) return '/'
  return /^[A-Za-z]:$/.test(t) && s.length > t.length ? `${t}/` : t
}

// The session's ankur dir outside git: `<home>/.claude/ankur/<session id>`. The workspace pick lives in it.
export function homeSessionDir(home: string, sessionId: string): string {
  return `${slashedPath(home)}/.claude/ankur/${safeName(sessionId)}`
}

// The file that holds a workspace session's pick, inside its home-fallback ankur dir.
export const WORKSPACE_FILE = 'workspace.json'
export const workspacePickPath = (home: string, sessionId: string): string => `${homeSessionDir(home, sessionId)}/${WORKSPACE_FILE}`

// `workspace` is the folder's real path; `given`, when present, is the folder as the session spells it (its cwd, which may run
// through a link). A pick counts only for a session whose cwd is one of the two.
export type WorkspacePick = { v: 1; workspace: string; repo: string; pickedAt: string; given?: string }

// Whether a path is absolute in either OS's spelling: `/x`, a drive path `C:/x` or `C:\x`, or a UNC share `\\host\x`. A bare
// drive (`C:x`) is drive-relative, so not absolute. The one rule every hand-written absolute check in the plugin uses; workflows-src/stage
// has its own copy (isAbsPath in runner.js) because stage.js may import nothing.
export const isAbsolutePath = (p: string): boolean => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\')
const absolute = isAbsolutePath

// The pick in a workspace.json text, or undefined when the text is not a valid pick: both paths absolute, the repo inside the workspace.
export function parseWorkspacePick(text: string): WorkspacePick | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  if (r.v !== 1 || typeof r.workspace !== 'string' || typeof r.repo !== 'string' || typeof r.pickedAt !== 'string') return undefined
  if (!absolute(r.workspace) || !absolute(r.repo)) return undefined
  const ws = slashedPath(r.workspace)
  const repo = slashedPath(r.repo)
  if (!insideFolder(ws, repo)) return undefined
  if (r.given !== undefined && (typeof r.given !== 'string' || !absolute(r.given))) return undefined
  return { v: 1, workspace: ws, repo, pickedAt: r.pickedAt, ...(typeof r.given === 'string' ? { given: slashedPath(r.given) } : {}) }
}

// Whether a pick was made for the folder the session runs in: its cwd is the pick's workspace, as resolved or as given.
export function pickMatchesCwd(pick: WorkspacePick, cwd: string | undefined): boolean {
  if (cwd === undefined || cwd === '') return false
  return samePath(pick.workspace, cwd) || (pick.given !== undefined && samePath(pick.given, cwd))
}

// Whether `inner` is strictly below `outer` (case-insensitive on a Windows drive path), with no `..` segment.
export function insideFolder(outer: string, inner: string): boolean {
  const o = slashedPath(outer)
  const i = slashedPath(inner)
  if (i.split('/').some(s => s === '..' || s === '.')) return false
  const fold = /^[A-Za-z]:\//.test(o) ? (s: string) => s.toLowerCase() : (s: string) => s
  const prefix = o.endsWith('/') ? fold(o) : `${fold(o)}/`
  return fold(i).startsWith(prefix) && fold(i).length > prefix.length
}

// The repo a session works in, and how it was found. `cwd`: the session cwd is in a git repo (today's case). `workspace`: the
// cwd is not, and the session picked a repo under it. undefined: neither (no git repo, no pick, or a pick that is no longer a
// repo or was made for another folder). `commonDirOf` answers a dir's git common dir, undefined outside git; `read` a file's
// text, undefined when it cannot be read.
export type SessionRepo = { repo: string; common: string; via: 'cwd' | 'workspace' }
export async function resolveSessionRepo(ctx: {
  cwd: string | undefined
  home: string | undefined
  sessionId: string | undefined
  commonDirOf: (dir: string) => Promise<string | undefined>
  read: (path: string) => Promise<string | undefined>
}): Promise<SessionRepo | undefined> {
  if (ctx.cwd !== undefined && ctx.cwd !== '') {
    const common = await ctx.commonDirOf(ctx.cwd)
    if (common !== undefined && common !== '') return { repo: slashedPath(ctx.cwd), common, via: 'cwd' }
  }
  const pick = await pickOf(ctx)
  if (pick === undefined || !pickMatchesCwd(pick, ctx.cwd)) return undefined
  const common = await ctx.commonDirOf(pick.repo)
  return common === undefined || common === '' ? undefined : { repo: pick.repo, common, via: 'workspace' }
}

// The session's workspace pick, when it has a valid one.
export async function pickOf(ctx: {
  home: string | undefined
  sessionId: string | undefined
  read: (path: string) => Promise<string | undefined>
}): Promise<WorkspacePick | undefined> {
  if (ctx.home === undefined || ctx.home === '' || ctx.sessionId === undefined || ctx.sessionId === '') return undefined
  const text = await ctx.read(workspacePickPath(ctx.home, ctx.sessionId))
  if (text === undefined) return undefined
  // keyed by the session id; resolveSessionRepo and floorRepo also check that it was made for the session's folder
  return parseWorkspacePick(text)
}

export function samePath(a: string, b: string): boolean {
  const x = slashedPath(a)
  const y = slashedPath(b)
  return /^[A-Za-z]:\//.test(x) ? x.toLowerCase() === y.toLowerCase() : x === y
}
