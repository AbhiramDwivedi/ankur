// A crew's stage script: the plugin's stage.js text with that crew's stage args appended as the function ankurStageArgs.
// factory start writes it (crewArgsFile in bin/factory/start.ts), stage.js reads its args from it (workflows-src/stage/args.js),
// and the Workflow gate reads the same args back to judge the call (pluginScriptMatch in hooks/register.ts). So a stage launch
// passes no args and no hook changes the Workflow call's input, which auto mode would refuse. No import at all, so the hooks
// module can use it.

/** The text between stage.js and the args JSON. stage.js is a function body, so the declaration hoists above its top. */
export const STAGE_ARGS_HEAD = '\n// ankur stage args, written by factory start; the Workflow gate reads them back\nfunction ankurStageArgs() {\n  return '
/** The text after the args JSON, the script's end. */
export const STAGE_ARGS_TAIL = '\n}\n'

/** The crew stage script for `args`: stageText, then the args as one JSON line inside ankurStageArgs. */
export function stageScriptWithArgs(stageText: string, args: Record<string, unknown>): string {
  return `${stageText}${STAGE_ARGS_HEAD}${JSON.stringify(args)}${STAGE_ARGS_TAIL}`
}

/**
 * The args a crew stage script carries. undefined when `text` is not stageText with more after it. Otherwise the args object
 * when the rest is exactly STAGE_ARGS_HEAD, one JSON object in the form JSON.stringify writes, and STAGE_ARGS_TAIL, with no
 * `__proto__` key anywhere (a JS object literal reads that key as the prototype, JSON.parse as a plain key); else null, which
 * the gate refuses.
 */
export function embeddedStageArgs(text: string, stageText: string): Record<string, unknown> | null | undefined {
  if (stageText === '' || text.length <= stageText.length || !text.startsWith(stageText)) return undefined
  const rest = text.slice(stageText.length)
  if (!rest.startsWith(STAGE_ARGS_HEAD) || !rest.endsWith(STAGE_ARGS_TAIL)) return null
  const json = rest.slice(STAGE_ARGS_HEAD.length, rest.length - STAGE_ARGS_TAIL.length)
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  if (JSON.stringify(parsed) !== json || hasProtoKey(parsed)) return null
  return parsed as Record<string, unknown>
}

function hasProtoKey(value: unknown): boolean {
  const stack: unknown[] = [value]
  while (stack.length > 0) {
    const v = stack.pop()
    if (v === null || typeof v !== 'object') continue
    if (!Array.isArray(v) && Object.hasOwn(v, '__proto__')) return true
    for (const child of Object.values(v)) stack.push(child)
  }
  return false
}
