import type { CalendarEvent, CalendarPort, MoveResult, NoticePort } from '../src/executor.ts'
import type { Item } from '../src/journal.ts'
import type { Slot } from '../src/planner.ts'

// An in-memory calendar with Google's conditional-write semantics, plus switches for faults.
export class FakeCalendar implements CalendarPort {
  readonly events = new Map<string, CalendarEvent>()
  moves = 0
  #version = 0
  // Called before each move resolves; return 'apply-then-throw' to lose the response, 'throw' to fail before applying.
  fault: (eventId: string, call: number) => 'apply-then-throw' | 'throw' | 'conflict' | null = () => null
  latencyMs = 0

  add(id: string, start: number, end: number, movable = true): CalendarEvent {
    const event = { id, start, end, etag: this.#etag(), movable, label: id }
    this.events.set(id, event)
    return event
  }

  // Simulates someone else editing the booking from their phone.
  touch(id: string): void {
    const event = this.events.get(id)!
    this.events.set(id, { ...event, etag: this.#etag() })
  }

  async get(id: string) {
    const event = this.events.get(id)
    return event ? { ...event } : null
  }

  async list(from: number, to: number) {
    return [...this.events.values()].filter(e => e.start < to && from < e.end).map(e => ({ ...e }))
  }

  async create(label: string, slot: Slot, booking?: string) {
    const event = { ...this.add(`${label}-${this.events.size}`, slot.start, slot.end), label, booking }
    this.events.set(event.id, event)
    return { ...event }
  }

  async remove(id: string) {
    this.events.delete(id)
  }

  async move(id: string, to: Slot, etag: string): Promise<MoveResult> {
    const call = ++this.moves
    if (this.latencyMs) await new Promise(r => setTimeout(r, this.latencyMs))
    const fault = this.fault(id, call)
    if (fault === 'throw') throw new Error('socket hang up')
    if (fault === 'conflict') return { ok: false, status: 412 }
    const event = this.events.get(id)
    if (!event || event.etag !== etag) return { ok: false, status: 412 }
    const updated = { ...event, ...to, etag: this.#etag() }
    this.events.set(id, updated)
    if (fault === 'apply-then-throw') throw new Error('response lost')
    return { ok: true, etag: updated.etag }
  }

  #etag() {
    return `"v${++this.#version}"`
  }
}

export class FakeNotices implements NoticePort {
  readonly sent: Array<{ eventId: string; chatId: number }> = []
  fail: (eventId: string) => 'throw' | 'unreachable' | null = () => null

  async send(item: Item, chatId: number) {
    const fault = this.fail(item.eventId)
    if (fault === 'throw') throw new Error('timeout')
    if (fault === 'unreachable') return 'unreachable' as const
    this.sent.push({ eventId: item.eventId, chatId })
    return 'sent' as const
  }
}
