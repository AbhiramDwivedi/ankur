// The command that opens a Claude Code session with ankur loaded in a repo, ready to paste. Never imports factory.ts.
import { flat } from '../core.ts'
import { shellWord } from '../shell-word.ts'
import { PLUGIN } from './cli.ts'

// On Windows the line has to work in PowerShell and in Git Bash: `;` between the commands (Windows PowerShell has no `&&`), forward
// slashes, and single quotes, which both read literally. A path that holds a single quote cannot be written the same way for both, and
// takes double quotes. A plugin installed from a marketplace is loaded in every session, so it needs no flag.
export function openSessionCommand(repo: string, plugin: string = PLUGIN, platform: NodeJS.Platform = process.platform): string {
  const word = (p: string): string => (platform === 'win32' && p.includes("'") ? `"${p}"` : shellWord(p))
  const dir = flat(plugin).replace(/\/+$/, '')
  const claude = /\/\.claude\/plugins\/(cache|marketplaces)\//.test(dir) ? 'claude' : `claude --plugin-dir ${word(dir)}`
  return `cd ${word(flat(repo))}${platform === 'win32' ? '; ' : ' && '}${claude}`
}
