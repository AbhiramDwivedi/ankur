// One word of a POSIX shell command line. Pure, with no import, so the hooks module (which prints a command in a note) and the
// factory CLI (which prints commands in its output) quote by the same rule.
//
// A word made only of characters no shell reads is left as it is. Any other is put in single quotes, where the shell expands
// nothing (no `$()`, no backtick, no `$VAR`, no backslash), with each single quote of the word written as `'\''`.
export const shellWord = (v: string): string => (/^[A-Za-z0-9._\/:@%+=,-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`)
