// A run before its crews (FloorView.setup), on the Garden and Crews tabs: the stage and how long the run has gone, what waits on the
// client, and the ankur agents the main session runs outside every crew. The words come from setup.ts.
import type { El, PaneData } from '../view.tsx'
import type { SetupView } from '../types.ts'
import { TONE } from '../style.ts'
import { setupLines } from '../setup.ts'

export function setup(el: El, d: PaneData, s: SetupView, withCrews = false) {
  const { Box, Text } = el
  return (
    <Box flexDirection="column">
      {setupLines(s, d.view.loadedAt, withCrews).map(l => (
        <Text key={l.key} wrap="wrap" {...(l.tone === 'attention' ? { color: TONE.attention, bold: true as const } : l.tone === 'dim' ? { dimColor: true as const } : {})}>{l.text}</Text>
      ))}
    </Box>
  )
}
