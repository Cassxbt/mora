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

// Only clients can be in the chair: a fixed block (lunch, a dentist) never hides an overrun.
// The calendar cannot see who is actually in the chair. When the previous client overran,
// the next booking already "started" on paper, so Mora offers both readings and defaults
// to the overrun: that is the moment people open it.
export function chairCandidates(day: Appointment[], now: number): Appointment[] {
  const clients = day.filter(a => a.movable && a.end > a.start)
  const overrun = clients.filter(a => a.end <= now && now - a.end < OVERRUN_WINDOW).sort((a, b) => b.end - a.end)[0]
  const scheduled = clients.find(a => a.start <= now && now < a.end)
  return [overrun, scheduled].filter((a): a is Appointment => a !== undefined)
}

// Default "free at": the chair's scheduled end, or now if that has already passed, on a 5-minute grid.
export function defaultFreeAt(chair: Appointment | undefined, now: number): number {
  const base = Math.max(now, chair?.end ?? now)
  return Math.ceil(base / STEP) * STEP
}

// Everyone after the chair who has not finished on paper, in calendar order. Fixed blocks that
// are still running stay in, so the preview refuses exactly where the executor would.
export function waiting(day: Appointment[], chair: Appointment | undefined, now: number): Appointment[] {
  return day
    .filter(a => a.end > now && a.id !== chair?.id && (!a.movable || !chair || a.start >= chair.start))
    .sort((a, b) => a.start - b.start)
}

export function plan(upcoming: Appointment[], ready: number, rules: DayRules): Plan {
  const sorted = [...upcoming].sort((a, b) => a.start - b.start)
  const moves: Move[] = []
  let cursor = ready

  for (const [index, appointment] of sorted.entries()) {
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
