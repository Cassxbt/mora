// Writes eval/RESULTS.md from the labelled days.
//   npm run eval
import { writeFileSync } from 'node:fs'
import { rows, totals } from './score.ts'

const scored = rows()
const t = totals(scored)

const report = [
  '# Mora planner evaluation',
  '',
  `${t.days} hand-labelled salon days (\`eval/days.ts\`): overruns, gaps, cascades, cleanup buffers, closing time, fixed blocks, and a wearer correcting who is in the chair. ${t.refusals} of them have a correct answer of "refuse and send nothing".`,
  '',
  '| | Mora | Push everyone back |',
  '|---|---:|---:|',
  `| Days matching the labelled answer | **${t.correct}/${t.days}** | n/a |`,
  `| Clients messaged | ${t.messaged[0]} | ${t.messaged[1]} |`,
  `| Clients messaged though the delay never reached them | **${t.needless[0]}** | ${t.needless[1]} |`,
  `| Clients pushed past closing time | **${t.pastClosing[0]}** | ${t.pastClosing[1]} |`,
  `| Clients moved on top of a fixed block | **${t.clashes[0]}** | ${t.clashes[1]} |`,
  '',
  'Both columns are measured the same way. Reproduce with `npm run eval`.',
  '',
  '| Day | Mora |',
  '|---|---|',
  ...scored.map(r => `| ${r.c.name} | ${r.mora.correct ? 'correct' : `WRONG: ${r.mora.detail}`} |`),
  '',
].join('\n')

writeFileSync(new URL('RESULTS.md', import.meta.url), report)
console.log(report)
process.exitCode = t.correct === t.days ? 0 : 1
