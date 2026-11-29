import type { El, PaneData } from '../view.tsx'
import { verdictText } from '../view.tsx'
import { WIDTH } from '../style.ts'
import { TEXT } from '../text.ts'

// Newest first. The date column is fixed, so a multi-line decision wraps under its own text, and its why sits under it at the same indent.
export function decisions(el: El, d: PaneData) {
  const { Box, Text } = el
  const all = d.view.decisions
  const list = all.slice(-WIDTH.DECISIONS_MAX).reverse()
  return (
    <Box flexDirection="column">
      {list.length === 0 && <Text dimColor>{TEXT.decisions.empty}</Text>}
      {all.length > list.length && <Text dimColor>{TEXT.decisions.cut(list.length, all.length)}</Text>}
      {list.map((x, i) => (
        <Box key={`d${i}`} flexDirection="row">
          <Box width={WIDTH.DATE_COL} flexShrink={0}>
            <Text dimColor>{x.time}</Text>
          </Box>
          <Box flexGrow={1} flexShrink={1} flexDirection="column">
            <Text wrap="wrap">{verdictText(el, x.text)}</Text>
            <Text dimColor wrap="wrap">{TEXT.decisions.why(x.why)}</Text>
          </Box>
        </Box>
      ))}
    </Box>
  )
}
