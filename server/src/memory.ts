import type { CalendarEvent, CalendarPort, MoveResult } from './executor.ts'
import type { Slot } from './planner.ts'

// A calendar held in memory with Google's conditional-write semantics: every move names the
// version it was planned against, and a booking changed since then is refused with 412.
// Judge sandboxes run on it, and the tests extend it with faults.
export class MemoryCalendar implements CalendarPort {
  readonly events = new Map<string, CalendarEvent>()
  #version = 0
  #created = 0

  add(id: string, start: number, end: number, movable = true, label = id): CalendarEvent {
    const event = { id, start, end, etag: this.#etag(), movable, label }
    this.events.set(id, event)
    return { ...event }
  }

  // Someone else edited the booking, e.g. the client from their own phone.
  touch(id: string): void {
    const event = this.events.get(id)
    if (event) this.events.set(id, { ...event, etag: this.#etag() })
  }

  async get(id: string): Promise<CalendarEvent | null> {
    const event = this.events.get(id)
    return event ? { ...event } : null
  }

  async list(from: number, to: number): Promise<CalendarEvent[]> {
    return [...this.events.values()].filter(e => e.start < to && from < e.end).map(e => ({ ...e }))
  }

  async create(label: string, slot: Slot, booking?: string): Promise<CalendarEvent> {
    const event = { ...this.add(`${label}-${++this.#created}`, slot.start, slot.end, true, label), booking }
    this.events.set(event.id, event)
    return { ...event }
  }

  async remove(id: string): Promise<void> {
    this.events.delete(id)
  }

  async move(id: string, to: Slot, etag: string): Promise<MoveResult> {
    const event = this.events.get(id)
    if (!event || event.etag !== etag) return { ok: false, status: 412 }
    const updated = { ...event, ...to, etag: this.#etag() }
    this.events.set(id, updated)
    return { ok: true, etag: updated.etag }
  }

  #etag(): string {
    return `"v${++this.#version}"`
  }
}
