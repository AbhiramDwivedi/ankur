// Anthropic's list prices, in USD per million tokens, for the models a Claude Code session runs. Ankur prices spend with these when the
// repo's own `pricing` in .claude/ankur.json has no price for a model (the client's call of 2026-12-17, which reversed the earlier rule
// that the plugin carries no price). Copied from Anthropic's pricing page on LIST_PRICES_CHECKED: change them only from that page, and
// move the date with them.
// Each 5-minute cache write is 1.25x input and each 1-hour write 2x input. Cache reads are 0.025x input on Fable and Mythos 5.1 and 5.2,
// 0.05x on Opus and Sonnet 5.5, and 0.1x on the rest. Fast mode is priced from its own input rate with the same multipliers on top.
// Claude Haiku 5.5 bills a request whose prompt is over 100,000 tokens at its higher rates. Imports nothing.

export const LIST_PRICES_CHECKED = '2026-12-17'
export const LIST_PRICES_SOURCE = 'https://platform.claude.com/docs/en/about-claude/pricing'

type Rates = { inputPerMTok: number; outputPerMTok: number; cacheReadPerMTok: number; cacheWrite5mPerMTok: number; cacheWrite1hPerMTok: number }
type Price = Rates & { fast?: Rates; longContext?: Rates & { abovePromptTokens: number } }

// input, 5-minute cache write, 1-hour cache write, cache read, output: the order of the pricing page's columns
const rates = (input: number, write5m: number, write1h: number, read: number, output: number): Rates => ({
  inputPerMTok: input,
  cacheWrite5mPerMTok: write5m,
  cacheWrite1hPerMTok: write1h,
  cacheReadPerMTok: read,
  outputPerMTok: output,
})

const fable52 = { ...rates(8, 10, 16, 0.2, 40), fast: rates(16, 20, 32, 0.4, 80) }
const fable51 = rates(10, 12.5, 20, 0.25, 50)
const fable5 = rates(10, 12.5, 20, 1, 50)
const opus4 = rates(5, 6.25, 10, 0.5, 25)

/** Keyed by model id. A transcript's model matches a key when it is the key, or the key with a date suffix (`-20261201`) or a context tag (`[1m]`). */
export const LIST_PRICES: Readonly<Record<string, Price>> = {
  'claude-fable-5-2': fable52,
  'claude-mythos-5-2': fable52,
  'claude-fable-5-1': fable51,
  'claude-mythos-5-1': fable51,
  'claude-fable-5': fable5,
  'claude-mythos-5': fable5,
  'claude-opus-5-5': { ...rates(4, 5, 8, 0.2, 20), fast: rates(8, 10, 16, 0.4, 40) },
  'claude-opus-5': { ...rates(5, 6.25, 10, 0.5, 25), fast: rates(10, 12.5, 20, 1, 50) },
  'claude-opus-4-8': opus4,
  'claude-opus-4-7': opus4,
  'claude-opus-4-6': opus4,
  'claude-opus-4-5': opus4,
  'claude-sonnet-5-5': rates(2, 2.5, 4, 0.1, 10),
  'claude-sonnet-5': rates(2, 2.5, 4, 0.2, 10),
  'claude-sonnet-4-6': rates(3, 3.75, 6, 0.3, 15),
  'claude-haiku-5-5': { ...rates(0.1, 0.125, 0.2, 0.01, 0.5), longContext: { abovePromptTokens: 100_000, ...rates(0.5, 0.625, 1, 0.05, 2.5) } },
  'claude-haiku-4-5': rates(1, 1.25, 2, 0.1, 5),
}

/** The list price key for a transcript's model id: the id itself, or the id with a date suffix or a context tag. A newer model the table
 *  does not name gets none, so it shows as not priced rather than at an older model's rates. */
export function listKeyOf(model: string): string | undefined {
  for (const k of Object.keys(LIST_PRICES)) {
    if (!model.startsWith(k)) continue
    const rest = model.slice(k.length)
    if (rest === '' || /^-\d{8}(?!\d)/.test(rest) || /^[[@]/.test(rest)) return k
  }
  return undefined
}
