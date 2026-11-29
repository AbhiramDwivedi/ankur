import type { El, PaneCalls, PaneData } from '../view.tsx'
import { fitDiagram } from '../load.ts'
import { HOTKEY } from '../style.ts'
import { TEXT } from '../text.ts'

// One diagram at a time, drawn to fit the pane: box art, or a list of its edges under a note, or (a kind the floor cannot read) its
// source as wrapped code. It never scrolls sideways and no line of it is cut.
export function design(el: El, d: PaneData, k: PaneCalls) {
  const { Box, Text, Button, Code } = el
  const list = d.view.diagrams
  if (list.length === 0) return <Text dimColor>{TEXT.design.empty}</Text>
  const i = Math.min(Math.max(0, d.diagram), list.length - 1)
  const g = list[i]
  if (g === undefined) return <Text dimColor>{TEXT.design.none}</Text>
  const fit = fitDiagram(g, d.columns)
  const several = list.length > 1

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
        {several && <Button key="prev" plain hotkey={HOTKEY.design.prev} onPress={() => k.onDiagram((i + list.length - 1) % list.length)}>{TEXT.design.prev}</Button>}
        <Text dimColor>{TEXT.design.position(i + 1, list.length)}</Text>
        {several && <Button key="next" plain hotkey={HOTKEY.design.next} onPress={() => k.onDiagram((i + 1) % list.length)}>{TEXT.design.next}</Button>}
      </Box>
      <Text bold wrap="wrap">{g.heading}</Text>
      {fit.kind === 'list' && <Text dimColor wrap="wrap">{TEXT.design.list}</Text>}
      {fit.kind === 'source'
        ? <Code source={g.source} language="mermaid" wrap="wrap" />
        : fit.lines.map((l, j) => <Text key={`l${j}`} wrap="wrap">{l === '' ? ' ' : l}</Text>)}
    </Box>
  )
}
