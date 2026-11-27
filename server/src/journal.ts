import { DatabaseSync } from 'node:sqlite'
import type { Move } from './planner.ts'

// Every write is recorded before it is attempted, so a crash or a lost response can
// always be reconciled against the calendar instead of guessed.

export type CalendarState = 'pending' | 'writing' | 'written' | 'rolled_back' | 'needs_repair'
export type NoticeState = 'none' | 'sending' | 'sent' | 'unreachable' | 'too_late'
// 'call': the client declined and none of the offered times worked either.
export type Reply = 'accepted' | 'declined' | 'call' | null
export type Origin = 'wearer' | 'client'
export type OperationState = 'applying' | 'applied' | 'aborted' | 'needs_repair'

export type Item = {
  opId: string
  eventId: string
  label: string
  fromStart: number
  fromEnd: number
  toStart: number
  toEnd: number
  etagBefore: string
  etagAfter: string | null
  calendar: CalendarState
  notice: NoticeState
  reply: Reply
}

export type Operation = {
  id: string
  // The approved preview. Retrying a plan after it was refused creates a new attempt of it.
  planId: string
  origin: Origin
  delayMin: number
  state: OperationState
  // Why an operation stopped, phrased for the lens: "Anna changed her booking".
  note: string | null
  createdAt: number
  items: Item[]
}

// `etag` is the booking's version when the times were offered: a hand edit since then voids the offer.
export type Offer = { id: string; opId: string; eventId: string; chatId: number; etag: string; slots: Array<{ start: number; end: number }>; createdAt: number }

export class Journal {
  readonly #db: DatabaseSync

  constructor(path: string) {
    this.#db = new DatabaseSync(path)
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS operations (
        id TEXT PRIMARY KEY,
        plan_id TEXT NOT NULL,
        origin TEXT NOT NULL DEFAULT 'wearer',
        delay_min INTEGER NOT NULL,
        state TEXT NOT NULL,
        note TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS items (
        op_id TEXT NOT NULL REFERENCES operations(id),
        event_id TEXT NOT NULL,
        label TEXT NOT NULL,
        from_start INTEGER NOT NULL, from_end INTEGER NOT NULL,
        to_start INTEGER NOT NULL, to_end INTEGER NOT NULL,
        etag_before TEXT NOT NULL,
        etag_after TEXT,
        calendar TEXT NOT NULL,
        notice TEXT NOT NULL DEFAULT 'none',
        reply TEXT,
        PRIMARY KEY (op_id, event_id)
      );
      CREATE TABLE IF NOT EXISTS offers (
        id TEXT PRIMARY KEY,
        op_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        chat_id INTEGER NOT NULL,
        etag TEXT NOT NULL,
        slots TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        used INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS bookings (
        token TEXT PRIMARY KEY,
        chat_id INTEGER NOT NULL,
        slot_start INTEGER NOT NULL,
        slot_end INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        muted INTEGER NOT NULL DEFAULT 0,
        withdrawn INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS clients (
        token TEXT PRIMARY KEY,
        event_id TEXT NOT NULL UNIQUE,
        chat_id INTEGER,
        muted INTEGER NOT NULL DEFAULT 0,
        booked_at INTEGER
      );
    `)
    // Journals created before self-bookings were timestamped gain the column in place.
    const columns = this.#db.prepare('PRAGMA table_info(clients)').all() as Array<{ name: string }>
    if (!columns.some(c => c.name === 'booked_at')) this.#db.exec('ALTER TABLE clients ADD COLUMN booked_at INTEGER')
    const pending = this.#db.prepare('PRAGMA table_info(bookings)').all() as Array<{ name: string }>
    if (!pending.some(c => c.name === 'withdrawn')) this.#db.exec('ALTER TABLE bookings ADD COLUMN withdrawn INTEGER NOT NULL DEFAULT 0')
  }

  // The idempotency lock, taken atomically before any provider is touched: a plan has at most
  // one live attempt. Repeated taps get that attempt back; a refused plan may be tried again.
  claim(
    planId: string,
    delayMin: number,
    moves: Array<Move & { etag: string }>,
    now: number,
    origin: Origin = 'wearer',
  ): { opId: string; fresh: boolean } {
    const insertItem = this.#db.prepare(`INSERT INTO items
      (op_id, event_id, label, from_start, from_end, to_start, to_end, etag_before, calendar)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`)
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const live = this.#liveAttempt(planId)
      if (live) {
        this.#db.exec('ROLLBACK')
        return { opId: live, fresh: false }
      }
      const { attempts } = this.#db.prepare('SELECT COUNT(*) AS attempts FROM operations WHERE plan_id = ?').get(planId) as { attempts: number }
      const opId = attempts === 0 ? planId : `${planId}-${attempts + 1}`
      this.#db
        .prepare('INSERT INTO operations (id, plan_id, origin, delay_min, state, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(opId, planId, origin, delayMin, 'applying', now)
      for (const m of moves) insertItem.run(opId, m.id, m.label, m.from.start, m.from.end, m.to.start, m.to.end, m.etag)
      this.#db.exec('COMMIT')
      return { opId, fresh: true }
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  liveAttempt(planId: string): Operation | null {
    const id = this.#liveAttempt(planId)
    return id ? this.operation(id) : null
  }

  #liveAttempt(planId: string): string | null {
    const row = this.#db
      .prepare("SELECT id FROM operations WHERE plan_id = ? AND state != 'aborted' ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get(planId) as { id: string } | undefined
    return row?.id ?? null
  }

  setOperation(id: string, state: OperationState, note?: string): void {
    this.#db.prepare('UPDATE operations SET state = ?, note = COALESCE(?, note) WHERE id = ?').run(state, note ?? null, id)
  }

  setCalendar(opId: string, eventId: string, state: CalendarState, etagAfter?: string | null): void {
    this.#db
      .prepare('UPDATE items SET calendar = ?, etag_after = COALESCE(?, etag_after) WHERE op_id = ? AND event_id = ?')
      .run(state, etagAfter ?? null, opId, eventId)
  }

  setNotice(opId: string, eventId: string, state: NoticeState): void {
    this.#db.prepare('UPDATE items SET notice = ? WHERE op_id = ? AND event_id = ?').run(state, opId, eventId)
  }

  // Only the newest change that actually reached the calendar may collect a reply for a booking.
  setReply(opId: string, eventId: string, reply: Exclude<Reply, null>): boolean {
    if (this.latestApplied(eventId) !== opId) return false
    return this.#db.prepare('UPDATE items SET reply = ? WHERE op_id = ? AND event_id = ?').run(reply, opId, eventId).changes === 1
  }

  latestApplied(eventId: string): string | null {
    const row = this.#db
      .prepare(`SELECT i.op_id AS opId FROM items i JOIN operations o ON o.id = i.op_id
                WHERE i.event_id = ? AND o.state = 'applied' AND i.calendar = 'written'
                ORDER BY o.created_at DESC, o.rowid DESC LIMIT 1`)
      .get(eventId) as { opId: string } | undefined
    return row?.opId ?? null
  }

  // Bookings moved since `since` whose client has not confirmed the newest time they were sent.
  openItems(since: number): Item[] {
    const rows = this.#db
      .prepare(`SELECT * FROM (
                  SELECT i.*, o.created_at AS op_created,
                         ROW_NUMBER() OVER (PARTITION BY i.event_id ORDER BY o.created_at DESC, o.rowid DESC) AS newest
                  FROM items i JOIN operations o ON o.id = i.op_id
                  WHERE o.state = 'applied' AND i.calendar = 'written')
                WHERE newest = 1 AND op_created >= ? AND (reply IS NULL OR reply != 'accepted')
                ORDER BY to_start`)
      .all(since) as Record<string, never>[]
    return rows.map(toItem)
  }

  operation(id: string): Operation | null {
    const op = this.#db.prepare('SELECT id, plan_id, origin, delay_min, state, note, created_at FROM operations WHERE id = ?').get(id) as
      | { id: string; plan_id: string; origin: Origin; delay_min: number; state: OperationState; note: string | null; created_at: number }
      | undefined
    if (!op) return null
    const items = (this.#db.prepare('SELECT * FROM items WHERE op_id = ? ORDER BY from_start').all(id) as Record<string, never>[]).map(toItem)
    return { id: op.id, planId: op.plan_id, origin: op.origin, delayMin: op.delay_min, state: op.state, note: op.note, createdAt: op.created_at, items }
  }

  // The change the wearer should see. A client's own pick that failed was already handled in
  // their chat (they got fresh times), so it never takes over the lens.
  latestOperation(): Operation | null {
    const row = this.#db
      .prepare("SELECT id FROM operations WHERE NOT (origin = 'client' AND state = 'aborted') ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get() as { id: string } | undefined
    return row ? this.operation(row.id) : null
  }

  // Operations a restart must pick up: mid-write, or applied with clients not yet told.
  unfinished(): string[] {
    const rows = this.#db
      .prepare(`SELECT id FROM operations o WHERE state = 'applying'
                OR (state = 'applied' AND EXISTS (SELECT 1 FROM items i WHERE i.op_id = o.id AND i.notice = 'none'))
                ORDER BY created_at, rowid`)
      .all() as { id: string }[]
    return rows.map(r => r.id)
  }

  saveOffer(offer: Offer): void {
    // Offers live fifteen minutes; anything a day old is only clutter.
    this.#db.prepare('DELETE FROM offers WHERE created_at < ?').run(offer.createdAt - 86_400_000)
    this.#db
      .prepare('INSERT INTO offers (id, op_id, event_id, chat_id, etag, slots, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(offer.id, offer.opId, offer.eventId, offer.chatId, offer.etag, JSON.stringify(offer.slots), offer.createdAt)
  }

  // An offer is spent by its first answer; a second tap, or a forwarded button, gets nothing.
  takeOffer(id: string, chatId: number): Offer | null {
    const row = this.#db
      .prepare('UPDATE offers SET used = 1 WHERE id = ? AND chat_id = ? AND used = 0 RETURNING *')
      .get(id, chatId) as Record<string, never> | undefined
    if (!row) return null
    return { id: row.id, opId: row.op_id, eventId: row.event_id, chatId: row.chat_id, etag: row.etag, slots: JSON.parse(row.slots), createdAt: row.created_at }
  }

  // A link binds to the first chat that presses Start, and only that chat can use it again
  // (pressing Start after /stop resumes messages). A forwarded link never re-points notices.
  bindClient(token: string, chatId: number): string | null {
    const row = this.#db
      .prepare('UPDATE clients SET chat_id = ?, muted = 0 WHERE token = ? AND (chat_id IS NULL OR chat_id = ?) RETURNING event_id')
      .get(chatId, token, chatId) as
      | { event_id: string }
      | undefined
    return row?.event_id ?? null
  }

  // A self-booking is written down before the calendar is asked to create it, so a crash or a
  // lost reply in between is settled by finding the event that carries this token.
  reserveBooking(token: string, chatId: number, slot: { start: number; end: number }, now: number): void {
    this.#db.prepare('INSERT INTO bookings (token, chat_id, slot_start, slot_end, created_at) VALUES (?, ?, ?, ?, ?)').run(token, chatId, slot.start, slot.end, now)
  }

  // The event exists: link it to the client and close the reservation in one step.
  settleBooking(token: string, eventId: string | null): void {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.#db.prepare('DELETE FROM bookings WHERE token = ? RETURNING chat_id, muted, created_at').get(token) as
        | { chat_id: number; muted: number; created_at: number }
        | undefined
      if (row && eventId) {
        this.#db
          .prepare('INSERT INTO clients (token, event_id, chat_id, muted, booked_at) VALUES (?, ?, ?, ?, ?)')
          .run(token, eventId, row.chat_id, row.muted, row.created_at)
      }
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  unsettledBookings(before: number): Array<{ token: string; chatId: number; slot: { start: number; end: number }; withdrawn: boolean }> {
    const rows = this.#db.prepare('SELECT * FROM bookings WHERE created_at < ?').all(before) as Array<Record<string, never>>
    return rows.map(r => ({ token: r.token, chatId: r.chat_id, slot: { start: r.slot_start, end: r.slot_end }, withdrawn: r.withdrawn === 1 }))
  }

  // The client was told the time is not theirs, but the calendar has not yet confirmed the event
  // is gone. The reservation stays until recovery removes it; it never counts as a booking.
  withdrawBooking(token: string): void {
    this.#db.prepare('UPDATE bookings SET withdrawn = 1 WHERE token = ?').run(token)
  }

  pendingBookingFor(chatId: number): number | null {
    const row = this.#db.prepare('SELECT slot_start FROM bookings WHERE chat_id = ? AND withdrawn = 0').get(chatId) as { slot_start: number } | undefined
    return row?.slot_start ?? null
  }

  // For the public proof page: when the last client booked themselves, and when a client last
  // picked a new time. Timestamps only.
  lastClientActivity(): { selfBooking: number | null; clientPick: number | null } {
    const booked = this.#db.prepare('SELECT MAX(booked_at) AS t FROM clients').get() as { t: number | null }
    const pick = this.#db.prepare("SELECT MAX(created_at) AS t FROM operations WHERE origin = 'client' AND state = 'applied'").get() as { t: number | null }
    return { selfBooking: booked.t, clientPick: pick.t }
  }

  unmuteChat(chatId: number): boolean {
    const pending = Number(this.#db.prepare('UPDATE bookings SET muted = 0 WHERE chat_id = ? AND muted = 1').run(chatId).changes)
    return Number(this.#db.prepare('UPDATE clients SET muted = 0 WHERE chat_id = ? AND muted = 1').run(chatId).changes) + pending > 0
  }

  enroll(token: string, eventId: string): void {
    this.#db.prepare('INSERT OR REPLACE INTO clients (token, event_id, chat_id) VALUES (?, ?, NULL)').run(token, eventId)
  }

  offersSince(chatId: number, since: number): number {
    return (this.#db.prepare('SELECT COUNT(*) AS n FROM offers WHERE chat_id = ? AND created_at >= ?').get(chatId, since) as { n: number }).n
  }

  // A client's /stop: no more messages and no open offers. The chat stays tied to its bookings
  // (muted), so a link cannot be re-claimed by someone else and the booking limit still holds.
  // Anything that client had not settled becomes a call on the stylist's lens.
  muteChat(chatId: number): void {
    // Spent, not deleted: the booking rate limit still counts them.
    this.#db.prepare('UPDATE offers SET used = 1 WHERE chat_id = ?').run(chatId)
    this.#db.prepare('UPDATE bookings SET muted = 1 WHERE chat_id = ?').run(chatId)
    this.#db
      .prepare(`UPDATE items SET reply = 'call' WHERE (reply IS NULL OR reply = 'declined')
                AND event_id IN (SELECT event_id FROM clients WHERE chat_id = ?)`)
      .run(chatId)
    this.#db.prepare('UPDATE clients SET muted = 1 WHERE chat_id = ?').run(chatId)
  }

  eventsFor(chatId: number): string[] {
    return (this.#db.prepare('SELECT event_id FROM clients WHERE chat_id = ?').all(chatId) as { event_id: string }[]).map(r => r.event_id)
  }

  close(): void {
    this.#db.close()
  }

  chatFor(eventId: string): number | null {
    const row = this.#db.prepare('SELECT chat_id FROM clients WHERE event_id = ? AND muted = 0').get(eventId) as
      | { chat_id: number | null }
      | undefined
    return row?.chat_id ?? null
  }
}

function toItem(row: Record<string, never>): Item {
  return {
    opId: row.op_id,
    eventId: row.event_id,
    label: row.label,
    fromStart: row.from_start,
    fromEnd: row.from_end,
    toStart: row.to_start,
    toEnd: row.to_end,
    etagBefore: row.etag_before,
    etagAfter: row.etag_after,
    calendar: row.calendar,
    notice: row.notice,
    reply: row.reply,
  }
}
