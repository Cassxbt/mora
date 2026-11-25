// Scores Mora's planner against the labelled days, next to the naive alternative most tools
// and most people use: push everyone after the chair back by the delay and tell them all.
//   npm run eval
import { writeFileSync } from 'node:fs'
import { plan, waiting, type Appointment } from '../server/src/planner.ts'
import { days, type Case } from './days.ts'

const at = (hhmm: string) => Date.parse(`2026-11-27T${hhmm}:00Z`)
const hhmm = (t: number) => new Date(t).toISOString().slice(11, 16)

function parse(entry: string): Appointment {
  const [label, span] = entry.split(' ')
  const [from, to] = span.split('-')
  const fixed = label.startsWith('#')
  const id = label.replace('#', '')
  return { id, label: id, start: at(from), end: at(to), movable: !fixed }
}

type Score = { correct: boolean; messaged: number; needless: number; pastClosing: number; clashes: number; detail: string }

function mora(c: Case, day: Appointment[], chair: Appointment | undefined, now: number, closingAt: number): Score {
  const result = plan(waiting(day, chair, now), at(c.free), { closingAt, bufferMs: (c.bufferMin ?? 0) * 60_000 })
  const got =
    result.kind === 'refused'
      ? { refuse: result.reason, by: result.blockedBy.id }
      : { move: Object.fromEntries(result.moves.map(m => [m.id, hhmm(m.to.start)])), spare: result.spared }
  const correct = JSON.stringify(got) === JSON.stringify(c.expect)
  const moves = result.kind === 'shift' ? result.moves : []
  const reached = 'move' in c.expect ? new Set(Object.keys(c.expect.move)) : new Set<string>()
  const fixed = day.filter(a => !a.movable)
  return {
    correct,
    messaged: moves.length,
    needless: moves.filter(m => !reached.has(m.id)).length,
    pastClosing: moves.filter(m => m.to.end > closingAt).length,
    clashes: moves.filter(m => fixed.some(f => m.to.start < f.end && f.start < m.to.end)).length,
    detail: correct ? '' : `got ${JSON.stringify(got)}`,
  }
}

function naive(c: Case, day: Appointment[], chair: Appointment | undefined, now: number, closingAt: number): Score {
  const delay = Math.max(0, at(c.free) - (chair?.end ?? Math.min(...day.filter(a => a.end > now).map(a => a.start))))
  const clients = waiting(day, chair, now).filter(a => a.movable)
  const fixed = waiting(day, chair, now).filter(a => !a.movable)
  const reached = 'move' in c.expect ? new Set(Object.keys(c.expect.move)) : new Set(clients.map(a => a.id))
  const shifted = clients.map(a => ({ ...a, start: a.start + delay, end: a.end + delay }))
  const messaged = delay > 0 ? shifted.length : 0
  return {
    correct: false,
    messaged,
    needless: delay > 0 ? shifted.filter(a => !reached.has(a.id)).length : 0,
    pastClosing: shifted.filter(a => a.end > closingAt).length,
    clashes: shifted.filter(a => fixed.some(f => a.start < f.end && f.start < a.end)).length,
    detail: '',
  }
}

const rows = days.map(c => {
  const day = c.day.map(parse)
  const chair = day.find(a => a.id === c.chair)
  const now = c.now ? at(c.now) : (chair?.end ?? at(c.free))
  const closingAt = at(c.closing ?? '19:00')
  return { c, mora: mora(c, day, chair, now, closingAt), naive: naive(c, day, chair, now, closingAt) }
})

const sum = (pick: (r: (typeof rows)[number]) => number) => rows.reduce((total, r) => total + pick(r), 0)
const correct = rows.filter(r => r.mora.correct).length
const refusals = days.filter(c => 'refuse' in c.expect).length

const report = [
  '# Mora planner evaluation',
  '',
  `${days.length} hand-labelled salon days (\`eval/days.ts\`): overruns, gaps, cascades, cleanup buffers, closing time, fixed blocks, and a wearer correcting who is in the chair. ${refusals} of them have a correct answer of "refuse and send nothing".`,
  '',
  '| | Mora | Push everyone back |',
  '|---|---:|---:|',
  `| Days matching the labelled answer | **${correct}/${days.length}** | n/a |`,
  `| Clients messaged | ${sum(r => r.mora.messaged)} | ${sum(r => r.naive.messaged)} |`,
  `| Clients messaged though the delay never reached them | **${sum(r => r.mora.needless)}** | ${sum(r => r.naive.needless)} |`,
  `| Clients pushed past closing time | **${sum(r => r.mora.pastClosing)}** | ${sum(r => r.naive.pastClosing)} |`,
  `| Clients moved on top of a fixed block | **${sum(r => r.mora.clashes)}** | ${sum(r => r.naive.clashes)} |`,
  '',
  'Both columns are measured the same way. Reproduce with `npm run eval`.',
  '',
  '| Day | Mora |',
  '|---|---|',
  ...rows.map(r => `| ${r.c.name} | ${r.mora.correct ? 'correct' : `WRONG: ${r.mora.detail}`} |`),
  '',
].join('\n')

writeFileSync(new URL('RESULTS.md', import.meta.url), report)
console.log(report)
process.exitCode = correct === days.length ? 0 : 1
