import type { MoveResult, NoticePort } from '../src/executor.ts'
import type { Item } from '../src/journal.ts'
import { MemoryCalendar } from '../src/memory.ts'
import type { Slot } from '../src/planner.ts'

// The sandbox calendar plus switches for faults.
export class FakeCalendar extends MemoryCalendar {
  moves = 0
  // Called before each move resolves; return 'apply-then-throw' to lose the response, 'throw' to fail before applying.
  fault: (eventId: string, call: number) => 'apply-then-throw' | 'throw' | 'conflict' | null = () => null
  latencyMs = 0

  override async move(id: string, to: Slot, etag: string): Promise<MoveResult> {
    const call = ++this.moves
    if (this.latencyMs) await new Promise(r => setTimeout(r, this.latencyMs))
    const fault = this.fault(id, call)
    if (fault === 'throw') throw new Error('socket hang up')
    if (fault === 'conflict') return { ok: false, status: 412 }
    const result = await super.move(id, to, etag)
    if (fault === 'apply-then-throw' && result.ok) throw new Error('response lost')
    return result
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
