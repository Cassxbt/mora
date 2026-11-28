// Decides which appointments a delay actually reaches. Pure: no I/O, no clock.

export type Appointment = {
  id: string
  start: number
  end: number
  // Only bookings Mora enrolled may move; anything else on the calendar is a fixed block.
  movable: boolean
  label: string
}

export type DayRules = {
  closingAt: number
  bufferMs: number
}

export type Slot = { start: number; end: number }

export type Move = { id: string; label: string; from: Slot; to: Slot }

export type Plan =
  | { kind: 'shift'; readyAt: number; moves: Move[]; spared: string[] }
  | { kind: 'refused'; readyAt: number; reason: 'closing' | 'fixed'; blockedBy: Appointment }

const MINUTE = 60_000
const STEP = 5 * MINUTE
const OVERRUN_WINDOW = 60 * MINUTE
// Beyond three, the wearer would cycle through people who almost certainly left long ago.
const MAX_OVERRAN = 3

// Only clients can be in the chair: a fixed block (lunch, a dentist) never hides an overrun.
// The calendar cannot see who is actually in the chair. After an overrun, every client whose
// slot began within the last hour could be the one still sitting there: a long overrun can run
// past the next client's whole slot while they wait. Mora defaults to the most recent overrun
// and lists the rest, latest first, then the booking scheduled now.
export function chairCandidates(day: Appointment[], now: number): Appointment[] {
  const clients = day.filter(a => a.movable && a.end > a.start)
  const overran = clients.filter(a => a.end <= now && now - a.end < OVERRUN_WINDOW).sort((a, b) => b.end - a.end).slice(0, MAX_OVERRAN)
  const scheduled = clients.find(a => a.start <= now && now < a.end)
  return scheduled ? [...overran, scheduled] : overran
}

// Default "free at": the chair's scheduled end, or now if that has already passed, on a 5-minute grid.
export function defaultFreeAt(chair: Appointment | undefined, now: number): number {
  const base = Math.max(now, chair?.end ?? now)
  return Math.ceil(base / STEP) * STEP
}

// Everyone still to be served, in calendar order: clients booked after the chair, including one
// whose slot ran out while the chair overran, and anything else not yet over on paper. Fixed
// blocks that are still running stay in, so the preview refuses exactly where the executor would.
export function waiting(day: Appointment[], chair: Appointment | undefined, now: number): Appointment[] {
  const queued = (a: Appointment) => chair !== undefined && a.movable && a.start >= chair.end
  // A client booked before the chair whose slot still runs on paper is not Mora's to move now,
  // but nobody can be put on top of it either: it counts as a fixed block.
  const earlier = (a: Appointment) => chair !== undefined && a.movable && a.start < chair.start
  return day
    .filter(a => a.id !== chair?.id && (a.end > now || queued(a)))
    .map(a => (earlier(a) ? { ...a, movable: false } : a))
    .sort((a, b) => a.start - b.start)
}

export function plan(upcoming: Appointment[], ready: number, rules: DayRules): Plan {
  const sorted = [...upcoming].sort((a, b) => a.start - b.start)
  const moves: Move[] = []
  let cursor = ready

  for (const [index, appointment] of sorted.entries()) {
    // A fixed block that is over before the wearer is even free is in nobody's way. One that ends
    // later either sits under a move already placed or blocks the next one, so it still refuses.
    if (!appointment.movable && appointment.end <= ready) continue
    if (appointment.start >= cursor) {
      return { kind: 'shift', readyAt: ready, moves, spared: sorted.slice(index).map(a => a.id) }
    }
    if (!appointment.movable) {
      return { kind: 'refused', readyAt: ready, reason: 'fixed', blockedBy: appointment }
    }
    const to = { start: cursor, end: cursor + (appointment.end - appointment.start) }
    if (to.end > rules.closingAt) {
      return { kind: 'refused', readyAt: ready, reason: 'closing', blockedBy: appointment }
    }
    moves.push({ id: appointment.id, label: appointment.label, from: { start: appointment.start, end: appointment.end }, to })
    cursor = to.end + rules.bufferMs
  }
  return { kind: 'shift', readyAt: ready, moves, spared: [] }
}

export type Hours = { opensAt: number; closesAt: number }

// Times a client could pick instead. Options never overlap each other, so the three offered
// are genuinely different choices, and each keeps the cleanup buffer clear of every booking.
export function openSlots(
  day: Appointment[],
  options: { duration: number; earliest: number; hours: Hours[]; bufferMs: number; stepMs: number; limit: number; ignore: string },
): Slot[] {
  const busy = day.filter(a => a.id !== options.ignore)
  const slots: Slot[] = []
  for (const { opensAt, closesAt } of options.hours) {
    let start = Math.ceil(Math.max(opensAt, options.earliest) / options.stepMs) * options.stepMs
    while (start + options.duration <= closesAt && slots.length < options.limit) {
      const slot = { start, end: start + options.duration }
      const clash = busy.find(a => slot.start < a.end + options.bufferMs && a.start < slot.end + options.bufferMs)
      if (clash) {
        start = Math.ceil((clash.end + options.bufferMs) / options.stepMs) * options.stepMs
        continue
      }
      slots.push(slot)
      start = Math.ceil(slot.end / options.stepMs) * options.stepMs
    }
  }
  return slots
}
