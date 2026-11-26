import { createHash, randomBytes } from 'node:crypto'
import type { CalendarEvent, CalendarPort, Executor } from './executor.ts'
import type { Journal, Offer } from './journal.ts'
import { openSlots, type Slot } from './planner.ts'
import { atClock, DAY_MS, localMidnight } from './time.ts'

// The client's side of Mora: when a new time does not suit them, they pick another one
// themselves, and it goes through the same guarded write as the stylist's change.
// Every outcome is explicit, and whenever a client is asked to contact the stylist,
// the stylist's lens says so too.

export type DeskSettings = { utcOffsetMin: number; opening: string; closing: string; bufferMin: number; serviceMin: number }

export type PickResult =
  | { kind: 'moved'; slot: Slot }
  | { kind: 'retry'; offer: Offer } // that time just went: here are fresh ones
  | { kind: 'call' } // nothing more can be done in chat; the stylist's lens shows a call
  | { kind: 'superseded' } // the stylist sent a newer time; that message is the live one
  | { kind: 'spent' } // this offer was already answered

export type BookingResult =
  | { kind: 'offer'; offer: Offer }
  | { kind: 'booked'; slot: Slot }
  | { kind: 'already'; start: number } // one upcoming booking per client keeps the calendar spam-proof
  | { kind: 'full' }
  | { kind: 'spent' }
  | { kind: 'slow_down' }
  | { kind: 'unsettled' } // the time was taken meanwhile and Mora is still clearing its own entry

const OFFER_LIMIT = 3
const OFFER_TTL_MS = 15 * 60_000
// Nobody can be at the salon in less time than this, so earlier slots are not offered.
const LEAD_MS = 30 * 60_000
const STEP_MS = 5 * 60_000
// Three booking offers a minute is plenty for a person and useless for a script.
const BOOKING_OFFERS_PER_MINUTE = 3
// Longer than a create can take with its connection retries.
const SETTLE_AFTER_MS = 2 * 60_000

export class FrontDesk {
  readonly #calendar: CalendarPort
  readonly #executor: Executor
  readonly #journal: Journal
  readonly #settings: DeskSettings

  constructor(calendar: CalendarPort, executor: Executor, journal: Journal, settings: DeskSettings) {
    this.#calendar = calendar
    this.#executor = executor
    this.#journal = journal
    this.#settings = settings
  }

  // Up to three free times today or tomorrow, the same length as the booking. Null when none fit.
  async offer(opId: string, eventId: string, chatId: number, now: number): Promise<Offer | null> {
    const booking = await this.#calendar.get(eventId)
    const op = this.#journal.operation(opId)
    if (!booking || !op) return null
    // The stylist is busy until the change they just made starts; the calendar alone cannot show that.
    const stylistFree = Math.min(...op.items.map(i => i.toStart))
    const slots = (await this.#free(booking.end - booking.start, Math.max(now + LEAD_MS, stylistFree), now, eventId))
      .filter(slot => slot.start !== booking.start)
      .slice(0, OFFER_LIMIT)
    return this.#save({ opId, eventId, chatId, etag: booking.etag, slots }, now)
  }

  // A new client (a QR code at the salon, a judge at Demo Day) books themselves into a free time.
  async openBooking(chatId: number, now: number): Promise<BookingResult> {
    if (this.#journal.offersSince(chatId, now - 60_000) >= BOOKING_OFFERS_PER_MINUTE) return { kind: 'slow_down' }
    const existing = await this.#upcomingBooking(chatId, now)
    if (existing !== null) return { kind: 'already', start: existing }
    const slots = (await this.#free(this.#settings.serviceMin * 60_000, now + LEAD_MS, now, '')).slice(0, OFFER_LIMIT)
    const offer = this.#save({ opId: '', eventId: '', chatId, etag: '', slots }, now)
    return offer ? { kind: 'offer', offer } : { kind: 'full' }
  }

  async book(offerId: string, index: number, chatId: number, name: string, now: number): Promise<BookingResult> {
    const offer = this.#journal.takeOffer(offerId, chatId)
    if (!offer || offer.eventId !== '') return { kind: 'spent' }
    const slot = offer.slots[index]
    if (!slot || now - offer.createdAt > OFFER_TTL_MS || slot.start < now + LEAD_MS) return this.openBooking(chatId, now)
    const pad = this.#settings.bufferMin * 60_000
    // Checked and created inside the schedule queue: a stylist's change, or this client's other
    // open offer, cannot land in between.
    const outcome = await this.#executor.exclusive(async (): Promise<BookingResult | null> => {
      const existing = await this.#upcomingBooking(chatId, now)
      if (existing !== null) return { kind: 'already', start: existing }
      if ((await this.#calendar.list(slot.start - pad, slot.end + pad)).length > 0) return null
      const token = randomBytes(12).toString('base64url')
      this.#journal.reserveBooking(token, chatId, slot, now)
      const event = await this.#createOrFind(name, slot, token)
      // Something booked outside Mora (a walk-in, a hand edit) may have landed while this was
      // being created. Then this booking is taken back and the client is offered the next times.
      // A booking is confirmed or re-offered only once the calendar shows which one is true.
      if (await this.#clashes(event.id, slot)) {
        if (await this.#removed(event.id)) {
          this.#journal.settleBooking(token, null)
          return null
        }
        this.#journal.withdrawBooking(token)
        return { kind: 'unsettled' }
      }
      this.#journal.settleBooking(token, event.id)
      return { kind: 'booked', slot }
    })
    return outcome ?? this.openBooking(chatId, now)
  }

  // A lost reply to "create" may still have created the event: look for this booking's token
  // before booking twice. If neither answers, recovery settles it once the calendar does.
  async #createOrFind(name: string, slot: Slot, token: string): Promise<CalendarEvent> {
    try {
      return await this.#calendar.create(name, slot, token)
    } catch (error) {
      if ((error as { definite?: boolean }).definite) {
        this.#journal.settleBooking(token, null)
        throw error
      }
      const landed = (await this.#calendar.list(slot.start, slot.end)).find(e => e.booking === token)
      if (landed) return landed
      throw error
    }
  }

  // Self-bookings interrupted between saving the reservation and linking the event. Each one
  // either has an event carrying its token, which is linked to the client now, or never reached
  // the calendar and is dropped. Only reservations older than any create still in flight count.
  // A withdrawn booking, or one that now clashes with something booked meanwhile, is removed
  // first and settled only once the calendar confirms it is gone; otherwise it is retried next pass.
  async recover(now: number): Promise<void> {
    const stuck = this.#journal.unsettledBookings(now - SETTLE_AFTER_MS)
    if (stuck.length === 0) return
    await this.#executor.exclusive(async () => {
      for (const { token, slot, withdrawn } of stuck) {
        const event = (await this.#calendar.list(slot.start, slot.end)).find(e => e.booking === token)
        if (!event) {
          this.#journal.settleBooking(token, null)
          continue
        }
        if (withdrawn || (await this.#clashes(event.id, slot))) {
          if (await this.#removed(event.id)) this.#journal.settleBooking(token, null)
          continue
        }
        this.#journal.settleBooking(token, event.id)
      }
    })
  }

  async #clashes(eventId: string, slot: Slot): Promise<boolean> {
    const pad = this.#settings.bufferMin * 60_000
    return (await this.#calendar.list(slot.start - pad, slot.end + pad)).some(e => e.id !== eventId)
  }

  #removed(eventId: string): Promise<boolean> {
    return this.#calendar.remove(eventId).then(
      () => true,
      () => false,
    )
  }

  // One calendar read, whatever the client's booking history. A booking still being settled counts.
  async #upcomingBooking(chatId: number, now: number): Promise<number | null> {
    const pending = this.#journal.pendingBookingFor(chatId)
    if (pending !== null) return pending
    const mine = new Set(this.#journal.eventsFor(chatId))
    if (mine.size === 0) return null
    const ahead = await this.#calendar.list(now, now + 2 * DAY_MS)
    return ahead.find(e => mine.has(e.id) && e.end > now)?.start ?? null
  }

  async #free(duration: number, earliest: number, now: number, ignore: string): Promise<Slot[]> {
    const today = localMidnight(now, this.#settings.utcOffsetMin)
    const hours = [today, today + DAY_MS].map(midnight => ({
      opensAt: atClock(midnight, this.#settings.opening),
      closesAt: atClock(midnight, this.#settings.closing),
    }))
    const day = await this.#calendar.list(today, today + 2 * DAY_MS)
    return openSlots(day, { duration, earliest, hours, bufferMs: this.#settings.bufferMin * 60_000, stepMs: STEP_MS, limit: OFFER_LIMIT + 1, ignore })
  }

  #save(fields: Omit<Offer, 'id' | 'createdAt'>, now: number): Offer | null {
    if (fields.slots.length === 0) return null
    const offer = { ...fields, id: randomBytes(4).toString('hex'), createdAt: now }
    this.#journal.saveOffer(offer)
    return offer
  }

  async pick(offerId: string, index: number, chatId: number, now: number): Promise<PickResult> {
    const offer = this.#journal.takeOffer(offerId, chatId)
    if (!offer) return { kind: 'spent' }
    if (this.#journal.latestApplied(offer.eventId) !== offer.opId) return { kind: 'superseded' }
    const slot = offer.slots[index]
    if (!slot || now - offer.createdAt > OFFER_TTL_MS) return this.#call(offer)
    try {
      if (slot.start < now + LEAD_MS) return await this.#reoffer(offer, now)
      const booking = await this.#calendar.get(offer.eventId)
      // Edited by hand since the offer (dragged, lengthened): the stylist decides, not a stale button.
      if (!booking || booking.etag !== offer.etag) return this.#call(offer)
      const planId = createHash('sha256').update(`${offer.id}:${index}`).digest('hex').slice(0, 12)
      const move = { id: booking.id, label: booking.label, from: { start: booking.start, end: booking.end }, to: slot, etag: booking.etag }
      const op = await this.#executor.apply(planId, Math.round((slot.start - booking.start) / 60_000), [move], now, 'client')
      if (op.state === 'applied') return { kind: 'moved', slot }
      if (op.state === 'aborted') return await this.#reoffer(offer, now)
      return this.#call(offer)
    } catch {
      return this.#call(offer)
    }
  }

  // "None of these work": the stylist calls them. False if this offer was already answered.
  decline(offerId: string, chatId: number): boolean {
    const offer = this.#journal.takeOffer(offerId, chatId)
    return offer !== null && this.#journal.setReply(offer.opId, offer.eventId, 'call')
  }

  // A client told to expect a call must appear on the stylist's lens as one.
  #call(offer: Offer): PickResult {
    this.#journal.setReply(offer.opId, offer.eventId, 'call')
    return { kind: 'call' }
  }

  async #reoffer(offer: Offer, now: number): Promise<PickResult> {
    if (this.#journal.latestApplied(offer.eventId) !== offer.opId) return { kind: 'superseded' }
    const next = await this.offer(offer.opId, offer.eventId, offer.chatId, now)
    return next ? { kind: 'retry', offer: next } : this.#call(offer)
  }
}
