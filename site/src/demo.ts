// The live demo on the home page. It runs Mora's real planner and lens copy on a sample day,
// so what a visitor sees here is what the glasses and the clients would see.
import type { Item, Operation } from '../../server/src/journal.ts'
import { bookedText, noticeText, previewLens, statusLens } from '../../server/src/lens.ts'
import { openSlots, plan, waiting, type Appointment, type Slot } from '../../server/src/planner.ts'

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

// "Need another time": the free times Mora would offer this client, found by the planner's own
// openSlots on the day as it stands after the change. Mirrors FrontDesk.offer: at least 30 minutes
// ahead, never before the stylist is free, the same length as the booking, three choices.
export function choices(lateMin: number, name: string): Slot[] {
  const [chair] = SALON.day
  const now = chair.end
  const result = plan(waiting(SALON.day, chair, now), chair.end + lateMin * 60_000, { closingAt: at(SALON.closing), bufferMs: 0 })
  if (result.kind !== 'shift') return []
  const moved = SALON.day.map(a => {
    const m = result.moves.find(x => x.id === a.id)
    return m ? { ...a, ...m.to } : a
  })
  const booking = moved.find(a => a.id === name)!
  const stylistFree = Math.min(...result.moves.map(m => m.to.start))
  const hours = [0, DAY_MS].map(offset => ({ opensAt: at('09:00') + offset, closesAt: at(SALON.closing) + offset }))
  return openSlots(moved, { duration: booking.end - booking.start, earliest: Math.max(now + 30 * 60_000, stylistFree), hours, bufferMs: 0, stepMs: 5 * 60_000, limit: 4, ignore: name })
    .filter(slot => slot.start !== booking.start)
    .slice(0, 3)
}

// The client picked one: their confirmation, and what the stylist's lens now says. Every other
// client who was told stays "not answered yet" until they reply.
export function picked(lateMin: number, name: string, slot: Slot): { lens: string; booked: string } {
  const s = scene(lateMin)
  const item = (label: string, opId: string, from: string, to: Slot, reply: Item['reply']): Item => ({
    opId, eventId: label, label, fromStart: at(from), fromEnd: at(from), toStart: to.start, toEnd: to.end,
    etagBefore: '', etagAfter: null, calendar: 'written', notice: 'sent', reply,
  })
  const others = s.messages.filter(m => m.name !== name).map(m => {
    const slotOf = s.day.find(d => d.name === m.name)!
    return item(m.name, 'wearer', slotOf.from, { start: at(slotOf.from), end: at(slotOf.to) }, null)
  })
  const own = s.day.find(d => d.name === name)!
  const op: Operation = {
    id: 'client', planId: 'client', origin: 'client', delayMin: 0, state: 'applied', note: null, createdAt: at('15:31'),
    items: [item(name, 'client', own.from, slot, 'accepted')],
  }
  return { lens: statusLens(op, others, 0), booked: bookedText(SALON.stylist, when(slot.start), slot.end, 0) }
}

