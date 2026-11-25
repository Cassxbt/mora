// The live demo on the home page. It runs Mora's real planner and lens copy on a sample day,
// so what a visitor sees here is what the glasses and the clients would see.
import { noticeText, previewLens } from '../../server/src/lens.ts'
import { plan, waiting, type Appointment } from '../../server/src/planner.ts'

const DAY = Date.UTC(2026, 10, 27)
const at = (hhmm: string) => DAY + (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))) * 60_000
const booking = (label: string, from: string, to: string, movable = true): Appointment => ({ id: label, label, start: at(from), end: at(to), movable })

const SALON = {
  stylist: 'Sam',
  closing: '19:00',
  day: [
    booking('Anna', '14:30', '15:30'),
    booking('Ben', '15:30', '16:00'),
    booking('Chloe', '16:00', '16:40'),
    booking('Dan', '17:20', '18:20'),
  ],
}

const clock = (t: number) => new Date(t).toISOString().slice(11, 16)

export type Scene = {
  lens: string
  messages: Array<{ name: string; text: string }>
  spared: string[]
  refused: string | null
  day: Array<{ name: string; from: string; to: string; moved: boolean; inChair: boolean }>
}

export function scene(lateMin: number): Scene {
  const [chair] = SALON.day
  const now = chair.end
  const ready = chair.end + lateMin * 60_000
  const result = plan(waiting(SALON.day, chair, now), ready, { closingAt: at(SALON.closing), bufferMs: 0 })
  const moves = result.kind === 'shift' ? result.moves : []
  const moved = new Map(moves.map(m => [m.id, m.to]))
  return {
    lens: previewLens(result, chair, false, () => true, 0, SALON.closing),
    messages: moves.map(m => ({ name: m.label, text: noticeText(SALON.stylist, m.from.start, m.to, 0) })),
    spared: result.kind === 'shift' ? result.spared : [],
    refused: result.kind === 'refused' ? `${result.blockedBy.label} would end after ${SALON.closing}. Nothing is written or sent.` : null,
    day: SALON.day.map(a => {
      const to = moved.get(a.id)
      return { name: a.label, from: clock(to?.start ?? a.start), to: clock(to?.end ?? a.end), moved: to !== undefined, inChair: a.id === chair.id }
    }),
  }
}
