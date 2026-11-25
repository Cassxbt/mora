import type { Item, Journal, Operation, Origin } from './journal.ts'
import type { Move, Slot } from './planner.ts'

// `booking`: the id a client's self-booking was saved under before the event was created.
export type CalendarEvent = { id: string; start: number; end: number; etag: string; movable: boolean; label: string; booking?: string }

export type MoveResult = { ok: true; etag: string } | { ok: false; status: number }

// `move` resolves with the provider's verdict and throws only when the outcome is unknown
// (timeout, dropped connection, 5xx), which is the case the journal exists for.
export interface CalendarPort {
  get(eventId: string): Promise<CalendarEvent | null>
  list(from: number, to: number): Promise<CalendarEvent[]>
  move(eventId: string, to: Slot, etag: string): Promise<MoveResult>
  create(label: string, slot: Slot, booking?: string): Promise<CalendarEvent>
  remove(eventId: string): Promise<void>
}

export interface NoticePort {
  // Throws when delivery is unknown; returns 'unreachable' when the client cannot be messaged.
  send(item: Item, chatId: number): Promise<'sent' | 'unreachable'>
}

export type ApprovedMove = Move & { etag: string }

type Placement = 'at_target' | 'at_origin' | 'elsewhere'
type WriteOutcome = 'written' | 'changed' | 'busy' | 'unknown'

const overlaps = (a: Slot, b: Slot) => a.start < b.end && b.start < a.end
// A change found by a restart hours later is no longer news a client should act on.
const ANNOUNCE_WITHIN_MS = 2 * 3_600_000
const STOPPED = 'Calendar stopped answering'

export class Executor {
  readonly #journal: Journal
  readonly #calendar: CalendarPort
  readonly #notices: NoticePort
  readonly #now: () => number
  readonly #bufferMs: number
  #tail: Promise<unknown> = Promise.resolve()

  constructor(journal: Journal, calendar: CalendarPort, notices: NoticePort, now: () => number = Date.now, bufferMs = 0) {
    this.#journal = journal
    this.#calendar = calendar
    this.#notices = notices
    this.#now = now
    this.#bufferMs = bufferMs
  }

  // One schedule change at a time: overlapping plans must see each other's writes.
  apply(planId: string, delayMin: number, moves: ApprovedMove[], now: number, origin: Origin = 'wearer'): Promise<Operation> {
    return this.#serial(async () => {
      const { opId, fresh } = this.#journal.claim(planId, delayMin, moves, now, origin)
      if (fresh) {
        try {
          await this.#run(opId)
        } catch {
          await this.#settleAfterFailure(opId)
        }
      }
      return this.#journal.operation(opId)!
    })
  }

  // Each unfinished operation is settled on its own; one stubborn booking never blocks the rest.
  // While the calendar cannot be read, an operation stays unfinished and the next pass retries it.
  recover(): Promise<void> {
    return this.#serial(async () => {
      for (const opId of this.#journal.unfinished()) {
        try {
          await this.#reconcileAndFinish(opId)
        } catch {
          // Still unreadable; nothing is guessed, and the next recovery pass tries again.
        }
      }
    })
  }

  // New bookings share the queue with schedule changes, so neither can slip in halfway through the other.
  exclusive<T>(task: () => Promise<T>): Promise<T> {
    return this.#serial(task)
  }

  #serial<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(task)
    this.#tail = result.catch(() => undefined)
    return result
  }

  async #run(opId: string): Promise<void> {
    const op = this.#journal.operation(opId)!
    const blocker = await this.#precheck(op)
    if (blocker) return this.#journal.setOperation(opId, 'aborted', blocker)
    for (const item of op.items) {
      const outcome = await this.#write(item)
      if (outcome === 'written') continue
      const note =
        outcome === 'changed' ? `${item.label} changed their booking` : outcome === 'busy' ? 'Calendar busy, try again' : `${item.label} could not be moved`
      return this.#unwind(opId, note)
    }
    await this.#finish(opId)
  }

  // Refuses before any write if a selected booking changed or something new sits in the way.
  async #precheck(op: Operation): Promise<string | null> {
    for (const item of op.items) {
      const live = await this.#calendar.get(item.eventId)
      if (!live || live.etag !== item.etagBefore) return `${item.label} changed their booking`
    }
    return this.#inTheWay(op)
  }

  // Every moved booking keeps the cleanup buffer clear after it. A client's own pick keeps it
  // before too; the stylist's first moved booking legitimately starts as the chair frees up.
  async #inTheWay(op: Operation): Promise<string | null> {
    const before = op.origin === 'client' ? this.#bufferMs : 0
    const targets = op.items.map(i => ({ start: i.toStart - before, end: i.toEnd + this.#bufferMs }))
    const window = await this.#calendar.list(Math.min(...targets.map(t => t.start)), Math.max(...targets.map(t => t.end)))
    const selected = new Set(op.items.map(i => i.eventId))
    const blocker = window.find(e => !selected.has(e.id) && targets.some(t => overlaps(t, e)))
    return blocker ? `${blocker.label} is in the way` : null
  }

  async #write(item: Item): Promise<WriteOutcome> {
    this.#journal.setCalendar(item.opId, item.eventId, 'writing')
    for (let attempt = 0; attempt < 2; attempt++) {
      let result
      try {
        result = await this.#calendar.move(item.eventId, { start: item.toStart, end: item.toEnd }, item.etagBefore)
      } catch {
        result = null
      }
      if (result?.ok) {
        this.#journal.setCalendar(item.opId, item.eventId, 'written', result.etag)
        return 'written'
      }
      // After a lost response, a refusal may only mean our own first attempt already landed.
      if (result === null || attempt > 0) {
        const placement = await this.#locate(item)
        if (placement.where === 'at_target') {
          this.#journal.setCalendar(item.opId, item.eventId, 'written', placement.etag)
          return 'written'
        }
        if (placement.where === 'elsewhere') {
          this.#journal.setCalendar(item.opId, item.eventId, 'needs_repair')
          return 'unknown'
        }
      }
      if (result && !result.ok) {
        this.#journal.setCalendar(item.opId, item.eventId, 'pending')
        return [404, 410, 412].includes(result.status) ? 'changed' : 'busy'
      }
    }
    this.#journal.setCalendar(item.opId, item.eventId, 'pending')
    return 'unknown'
  }

  // Puts every written booking back. A failed undo is never reported as undone.
  async #unwind(opId: string, note: string): Promise<void> {
    const op = this.#journal.operation(opId)!
    for (const item of op.items.filter(i => i.calendar === 'written').reverse()) {
      this.#journal.setCalendar(opId, item.eventId, (await this.#restore(item)) ? 'rolled_back' : 'needs_repair')
    }
    const broken = this.#journal.operation(opId)!.items.filter(i => i.calendar === 'needs_repair')
    if (broken.length) this.#journal.setOperation(opId, 'needs_repair', `${note}. Fix ${broken.map(i => i.label).join(', ')}`)
    else this.#journal.setOperation(opId, 'aborted', note)
  }

  async #restore(item: Item): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const live = await this.#calendar.get(item.eventId)
        if (live?.start === item.fromStart && live.end === item.fromEnd) return true
        if (!live || live.start !== item.toStart || live.end !== item.toEnd) return false
        const back = await this.#calendar.move(item.eventId, { start: item.fromStart, end: item.fromEnd }, live.etag)
        if (back.ok) return true
      } catch {
        // Unknown outcome: the next attempt reads the calendar before trying again.
      }
    }
    return false
  }

  // Clients hear about the new time only after every booking is confirmed in the calendar and
  // nothing booked meanwhile (a walk-in, a hand edit) sits in a new time. This holds for the
  // calendar as last read; a writer outside Mora can still change it a moment later.
  async #finish(opId: string): Promise<void> {
    const op = this.#journal.operation(opId)!
    for (const item of op.items) {
      const placement = await this.#locate(item)
      if (placement.where !== 'at_target') {
        this.#journal.setCalendar(opId, item.eventId, 'needs_repair')
        return this.#unwind(opId, `${item.label} did not stick`)
      }
    }
    const clash = await this.#inTheWay(op)
    if (clash) return this.#unwind(opId, clash)
    this.#journal.setOperation(opId, 'applied')
    await this.#notify(opId)
  }

  async #notify(opId: string): Promise<void> {
    const op = this.#journal.operation(opId)!
    // A time the client picked themselves is already agreed; the bot confirms it in that chat.
    if (op.origin === 'client') {
      for (const item of op.items) {
        this.#journal.setNotice(opId, item.eventId, 'sent')
        this.#journal.setReply(opId, item.eventId, 'accepted')
      }
      return
    }
    const now = this.#now()
    const stale = now - op.createdAt > ANNOUNCE_WITHIN_MS
    for (const item of op.items) {
      if (item.notice !== 'none') continue
      const chatId = this.#journal.chatFor(item.eventId)
      // No linked chat, old news, or a time that has already begun: the wearer tells them instead.
      if (chatId === null) {
        this.#journal.setNotice(opId, item.eventId, 'unreachable')
        continue
      }
      if (stale || now >= item.toStart) {
        this.#journal.setNotice(opId, item.eventId, 'too_late')
        continue
      }
      this.#journal.setNotice(opId, item.eventId, 'sending')
      try {
        this.#journal.setNotice(opId, item.eventId, await this.#notices.send(item, chatId))
      } catch {
        // Delivery unknown: leave it as 'sending' so the lens says so, rather than risk a duplicate.
      }
    }
  }

  async #reconcileAndFinish(opId: string): Promise<void> {
    for (const item of this.#journal.operation(opId)!.items) {
      if (item.calendar === 'needs_repair' || item.calendar === 'rolled_back') continue
      const placement = await this.#locate(item)
      if (placement.where === 'at_target') this.#journal.setCalendar(opId, item.eventId, 'written', placement.etag)
      else if (placement.where === 'at_origin') this.#journal.setCalendar(opId, item.eventId, 'pending')
      else this.#journal.setCalendar(opId, item.eventId, 'needs_repair')
    }
    const op = this.#journal.operation(opId)!
    if (op.state === 'applied') {
      // Announce only what the calendar still says; anything else needs the wearer instead.
      const drifted = op.items.filter(i => i.calendar !== 'written')
      if (drifted.length) return this.#journal.setOperation(opId, 'needs_repair', `${drifted[0].label} changed before clients were told`)
      return this.#notify(opId)
    }
    if (op.items.every(i => i.calendar === 'written')) await this.#finish(opId)
    else await this.#unwind(opId, 'Interrupted mid-change')
  }

  // When the calendar stops answering mid-change: put things back if it can be read again at once;
  // otherwise leave the operation open, name what to check, and let recovery finish it later.
  async #settleAfterFailure(opId: string): Promise<void> {
    try {
      for (const item of this.#journal.operation(opId)!.items) {
        if (item.calendar !== 'writing' && item.calendar !== 'written') continue
        const placement = await this.#locate(item)
        const state = placement.where === 'at_target' ? 'written' : placement.where === 'at_origin' ? 'pending' : 'needs_repair'
        this.#journal.setCalendar(opId, item.eventId, state, placement.etag)
      }
      await this.#unwind(opId, STOPPED)
    } catch {
      const touched = this.#journal.operation(opId)!.items.filter(i => i.calendar !== 'pending' && i.calendar !== 'rolled_back')
      this.#journal.setOperation(opId, 'applying', `${STOPPED}. Retrying${touched.length ? `. Check ${touched.map(i => i.label).join(', ')}` : ''}`)
    }
  }

  async #locate(item: Item): Promise<{ where: Placement; etag: string | null }> {
    const live = await this.#calendar.get(item.eventId)
    if (live?.start === item.toStart && live.end === item.toEnd) return { where: 'at_target', etag: live.etag }
    if (live?.start === item.fromStart && live.end === item.fromEnd) return { where: 'at_origin', etag: live.etag }
    return { where: 'elsewhere', etag: live?.etag ?? null }
  }
}
