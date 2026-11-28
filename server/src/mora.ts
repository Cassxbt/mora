import { createHash } from 'node:crypto'
import type { CalendarEvent, CalendarPort, Executor } from './executor.ts'
import type { Journal, Operation } from './journal.ts'
import { previewLens, statusLens } from './lens.ts'
import type { Heard } from './voice.ts'
import { atClock, localMidnight } from './time.ts'
import { chairCandidates, defaultFreeAt, plan, waiting, type Appointment, type Plan } from './planner.ts'
import type { Profile } from './profile.ts'

export type Settings = { utcOffsetMin: number; closing: string; bufferMin: number; profile?: Profile }

export type Preview = {
  planId: string
  freeAt: number
  chair: string | null
  // The name to show people; `chair` is the calendar's id and only ever sent back.
  chairLabel: string | null
  chairOptions: string[]
  canSend: boolean
  // More than one client could still be in the chair: the wearer confirms who before sending.
  confirmChair: boolean
  moving: number
  lens: string
}

export class Mora {
  readonly #calendar: CalendarPort
  readonly #executor: Executor
  readonly #journal: Journal
  readonly #settings: Settings

  constructor(calendar: CalendarPort, executor: Executor, journal: Journal, settings: Settings) {
    this.#calendar = calendar
    this.#executor = executor
    this.#journal = journal
    this.#settings = settings
  }

  // `late` is the one-tap preset: minutes behind the chair's scheduled end (or the next booking).
  async preview(now: number, options: { freeAt?: number; late?: number; chair?: string; sure?: boolean } = {}): Promise<Preview> {
    const { day, events, closingAt } = await this.#today(now)
    const candidates = chairCandidates(day, now)
    const clients = new Set(day.filter(a => a.movable).map(a => a.id))
    const chair = candidates.find(a => a.id === options.chair) ?? candidates[0]
    const anchor = chair?.end ?? waiting(day, undefined, now)[0]?.start ?? now
    // "Running 20 late" means 20 minutes behind schedule; if that moment has already gone, the
    // stylist is later still, so it counts from now instead of collapsing every preset onto now.
    const late = options.late ? anchor + options.late * 60_000 : undefined
    const fromLate = late === undefined ? undefined : late > now ? late : now + options.late! * 60_000
    const ready = notBefore(now, options.freeAt ?? fromLate ?? defaultFreeAt(chair, now))
    const result = plan(waiting(day, chair, now), ready, { closingAt, bufferMs: this.#settings.bufferMin * 60_000 })
    const sendable = result.kind === 'shift' && result.moves.length > 0
    // Whenever more than one client could be in the chair, the answer decides who is messaged,
    // so the wearer confirms it before anything can be sent.
    const ask = sendable && !options.sure && candidates.length > 1
    return {
      planId: planId(result, chair, events),
      freeAt: ready,
      chair: chair?.id ?? null,
      chairLabel: chair?.label ?? null,
      chairOptions: candidates.map(a => a.id),
      canSend: sendable && !ask,
      confirmChair: ask,
      moving: result.kind === 'shift' ? result.moves.length : 0,
      lens: previewLens(result, chair, ask, id => clients.has(id), this.#settings.utcOffsetMin, this.#settings.closing, this.#settings.profile),
    }
  }

  // Speech only ever picks the time; the wearer still sees the preview and taps to send.
  // Null when the wearer named an exact time that has already passed: that is asked again, not guessed.
  // `sure`: the wearer already confirmed who they are with; speaking a time must not ask again.
  async previewHeard(now: number, heard: Heard, chair?: string, sure = false): Promise<Preview | null> {
    if ('late' in heard) return this.preview(now, { late: heard.late, chair, sure })
    const said = atClock(this.#midnight(now), heard.freeAt)
    // A bare "free at 8" said at 3 pm means 8 tonight, not this morning. An exact time never moves.
    const freeAt = !heard.exact && said < now && said - this.#midnight(now) < 12 * 3_600_000 ? said + 12 * 3_600_000 : said
    // A time that has passed is said back to the wearer, never quietly turned into "now".
    if (freeAt + 60_000 <= now) return null
    return this.preview(now, { freeAt, chair, sure })
  }

  // The tap carries the plan id it approved. If the day changed since that preview,
  // nothing is written and the wearer gets the fresh preview instead.
  // `sure`: the wearer confirmed who is in the chair. The server checks this itself, so an
  // uncertain chair can never be sent on, whatever the client does.
  async commit(
    now: number,
    approvedPlanId: string,
    freeAt: number,
    chairId: string | null,
    sure = false,
  ): Promise<{ stale: Preview } | { op: Operation }> {
    const live = this.#journal.liveAttempt(approvedPlanId)
    if (live) return { op: live }
    const { day, events, closingAt } = await this.#today(now)
    const options = chairCandidates(day, now)
    const chair = options.find(a => a.id === chairId) ?? (chairId === null ? undefined : options[0])
    const result = plan(waiting(day, chair, now), notBefore(now, freeAt), { closingAt, bufferMs: this.#settings.bufferMin * 60_000 })
    const unconfirmed = !sure && options.length > 1
    if (unconfirmed || planId(result, chair, events) !== approvedPlanId || result.kind !== 'shift' || result.moves.length === 0) {
      return { stale: await this.preview(now, { freeAt, chair: chairId ?? undefined, sure }) }
    }
    const etags = new Map(events.map(e => [e.id, e.etag]))
    const delayMin = Math.round((result.moves[0].to.start - result.moves[0].from.start) / 60_000)
    const moves = result.moves.map(m => ({ ...m, etag: etags.get(m.id)! }))
    return { op: await this.#executor.apply(approvedPlanId, delayMin, moves, now) }
  }

  // `live` tells the glasses whether this still needs the wearer, so a relaunch reopens it.
  // Earlier changes today still count: a client who declined this morning stays on the lens.
  status(now: number): { op: Operation | null; lens: string; live: boolean } {
    const op = this.#journal.latestOperation()
    // Only what can still be acted on: a booking whose time has passed is history, not a task.
    const earlier = this.#journal.openItems(this.#midnight(now)).filter(i => i.opId !== op?.id && i.toEnd > now)
    if (!op) return { op, lens: statusLens(null, earlier, this.#settings.utcOffsetMin), live: earlier.length > 0 }
    const current = now - op.createdAt < LIVE_FOR_MS && needsWearer(op, now)
    return { op, lens: statusLens(op, earlier, this.#settings.utcOffsetMin), live: current || earlier.length > 0 }
  }

  #midnight(now: number): number {
    return localMidnight(now, this.#settings.utcOffsetMin)
  }

  async #today(now: number): Promise<{ day: Appointment[]; events: CalendarEvent[]; closingAt: number }> {
    const midnight = this.#midnight(now)
    const closingAt = atClock(midnight, this.#settings.closing)
    const events = await this.#calendar.list(midnight, midnight + 86_400_000)
    const day = events.map(({ id, start, end, movable, label }) => ({ id, start, end, movable, label }))
    return { day, events, closingAt }
  }
}

const LIVE_FOR_MS = 8 * 3_600_000

// A change stopped in the last few minutes is news: the wearer may have tapped and walked away.
const ABORT_NEWS_MS = 10 * 60_000

function needsWearer(op: Operation, now: number): boolean {
  if (op.state === 'applying' || op.state === 'needs_repair') return true
  if (op.state === 'aborted') return now - op.createdAt < ABORT_NEWS_MS
  if (op.state !== 'applied') return false
  return op.items.some(i => i.reply !== 'accepted' && i.toEnd > now)
}

// A preview left open on the lens must never schedule anyone into the past, and a time from
// any caller lands on a whole minute so it round-trips through the calendar exactly.
function notBefore(now: number, freeAt: number): number {
  const step = 5 * 60_000
  const minute = Number.isFinite(freeAt) ? Math.ceil(freeAt / 60_000) * 60_000 : 0
  return Math.max(minute, Math.ceil(now / step) * step)
}

// Binds a tap to exactly what was on the lens: the moves, the versions they were computed from, the chair.
function planId(result: Plan, chair: Appointment | undefined, events: CalendarEvent[]): string {
  const etag = new Map(events.map(e => [e.id, e.etag]))
  const moves = result.kind === 'shift' ? result.moves.map(m => [m.id, etag.get(m.id), m.to.start]) : result.blockedBy.id
  return createHash('sha256').update(JSON.stringify([result.kind, result.readyAt, chair?.id ?? null, moves])).digest('hex').slice(0, 12)
}
