// The live demo on the home page. It runs Mora's real planner and lens copy on a sample day,
// so what a visitor sees here is what the glasses and the clients would see.
import type { Item, Operation } from '../../server/src/journal.ts'
import { bookedText, noticeText, previewLens, statusLens } from '../../server/src/lens.ts'
import { openSlots, plan, waiting, type Appointment, type Slot } from '../../server/src/planner.ts'
import { PROFILES } from '../../server/src/profile.ts'

const DAY = Date.UTC(2026, 10, 27)
const at = (hhmm: string) => DAY + (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))) * 60_000
const booking = (label: string, from: string, to: string, movable = true): Appointment => ({ id: label, label, start: at(from), end: at(to), movable })

// The home page leads with an interview day; the studio and calls profiles share every rule.
const PROFILE = PROFILES.interview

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

const DAY_MS = 86_400_000
const clock = (t: number) => new Date(t).toISOString().slice(11, 16)
export const when = (t: number) => `${t >= DAY + DAY_MS ? 'Tomorrow' : 'Today'} ${clock(t)}`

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
    lens: previewLens(result, chair, false, () => true, 0, SALON.closing, PROFILE),
    messages: moves.map(m => ({ name: m.label, text: noticeText(SALON.stylist, m.from.start, m.to, 0, PROFILE) })),
    spared: result.kind === 'shift' ? result.spared : [],
    refused: result.kind === 'refused' ? `${result.blockedBy.label} would end after ${SALON.closing}. Nothing is written or sent.` : null,
    day: SALON.day.map(a => {
      const to = moved.get(a.id)
      return { name: a.label, from: clock(to?.start ?? a.start), to: clock(to?.end ?? a.end), moved: to !== undefined, inChair: a.id === chair.id }
    }),
  }
}

// What the clients have answered so far in the demo.
export type Answers = { confirmed: string[]; picks: Array<{ name: string; slot: Slot }> }

// The day as it stands after the change and every client's pick so far.
function current(lateMin: number, answers: Answers) {
  const [chair] = SALON.day
  const result = plan(waiting(SALON.day, chair, chair.end), chair.end + lateMin * 60_000, { closingAt: at(SALON.closing), bufferMs: 0 })
  const moves = result.kind === 'shift' ? result.moves : []
  const day = SALON.day.map(a => {
    const pick = answers.picks.find(p => p.name === a.id)
    const move = moves.find(m => m.id === a.id)
    return pick ? { ...a, ...pick.slot } : move ? { ...a, ...move.to } : a
  })
  return { chair, moves, day }
}

// "Need another time": the free times Mora would offer this client, found by the planner's own
// openSlots on the day as it stands, so a time another client already took is never offered.
// Mirrors FrontDesk.offer: at least 30 minutes ahead, never before the stylist is free, the same
// length as the booking, three choices.
export function choices(lateMin: number, name: string, answers: Answers): Slot[] {
  const { chair, moves, day } = current(lateMin, answers)
  if (moves.length === 0) return []
  const booking = day.find(a => a.id === name)!
  const stylistFree = Math.min(...moves.map(m => m.to.start))
  const hours = [0, DAY_MS].map(offset => ({ opensAt: at('09:00') + offset, closesAt: at(SALON.closing) + offset }))
  return openSlots(day, { duration: booking.end - booking.start, earliest: Math.max(chair.end + 30 * 60_000, stylistFree), hours, bufferMs: 0, stepMs: 5 * 60_000, limit: 4, ignore: name })
    .filter(slot => slot.start !== booking.start)
    .slice(0, 3)
}

export const bookedFor = (slot: Slot) => bookedText(SALON.stylist, when(slot.start), slot.end, 0, PROFILE)

// What the stylist's lens says after the clients' answers so far: the latest pick, plus anyone
// who has not answered. Before any pick, the status of the change itself.
export function lensAfter(lateMin: number, answers: Answers): string {
  const { moves } = current(lateMin, answers)
  const item = (opId: string, name: string, to: Slot, reply: Item['reply']): Item => {
    const from = SALON.day.find(a => a.id === name)!
    return { opId, eventId: name, label: name, fromStart: from.start, fromEnd: from.end, toStart: to.start, toEnd: to.end, etagBefore: '', etagAfter: null, calendar: 'written', notice: 'sent', reply }
  }
  const op = (id: string, origin: Operation['origin'], items: Item[]): Operation => ({ id, planId: id, origin, delayMin: lateMin, state: 'applied', note: null, createdAt: at('15:31'), items })
  const latest = answers.picks.at(-1)
  if (!latest) {
    const replies = moves.map(m => item('wearer', m.id, m.to, answers.confirmed.includes(m.id) ? 'accepted' : null))
    return statusLens(op('wearer', 'wearer', replies), [], 0)
  }
  const unanswered = moves
    .filter(m => !answers.confirmed.includes(m.id) && !answers.picks.some(p => p.name === m.id))
    .map(m => item('wearer', m.id, m.to, null))
  return statusLens(op('client', 'client', [item('client', latest.name, latest.slot, 'accepted')]), unanswered, 0)
}
