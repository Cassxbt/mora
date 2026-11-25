import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Executor, type ApprovedMove } from '../src/executor.ts'
import { Journal } from '../src/journal.ts'
import { FakeCalendar, FakeNotices } from './fakes.ts'

const MIN = 60_000
const T = Date.parse('2026-11-27T11:00:00Z')
// Tests run on a fixed clock an hour before the day starts, whatever the real date is.
const clock = () => T - 60 * MIN

function setup() {
  const calendar = new FakeCalendar()
  const notices = new FakeNotices()
  const journal = new Journal(':memory:')
  const anna = calendar.add('anna', T, T + 30 * MIN)
  const ben = calendar.add('ben', T + 30 * MIN, T + 60 * MIN)
  calendar.add('chloe', T + 120 * MIN, T + 150 * MIN)
  journal.enroll('tok-anna', 'anna')
  journal.enroll('tok-ben', 'ben')
  journal.bindClient('tok-anna', 101)
  journal.bindClient('tok-ben', 102)
  const moves: ApprovedMove[] = [
    { id: 'anna', label: 'anna', from: { start: anna.start, end: anna.end }, to: { start: T + 20 * MIN, end: T + 50 * MIN }, etag: anna.etag },
    { id: 'ben', label: 'ben', from: { start: ben.start, end: ben.end }, to: { start: T + 50 * MIN, end: T + 80 * MIN }, etag: ben.etag },
  ]
  return { calendar, notices, journal, moves, executor: new Executor(journal, calendar, notices, clock) }
}

const startOf = (calendar: FakeCalendar, id: string) => calendar.events.get(id)!.start

test('moves only the planned bookings, then tells each client once', async () => {
  const { calendar, notices, executor, moves } = setup()
  const op = await executor.apply('op1', 20, moves, T)
  assert.equal(op.state, 'applied')
  assert.equal(startOf(calendar, 'anna'), T + 20 * MIN)
  assert.equal(startOf(calendar, 'chloe'), T + 120 * MIN)
  assert.deepEqual(notices.sent, [{ eventId: 'anna', chatId: 101 }, { eventId: 'ben', chatId: 102 }])
})

test('refuses before writing anything when a booking changed since the preview', async () => {
  const { calendar, notices, executor, moves } = setup()
  calendar.touch('ben')
  const op = await executor.apply('op1', 20, moves, T)
  assert.equal(op.state, 'aborted')
  assert.equal(op.note, 'ben changed their booking')
  assert.equal(calendar.moves, 0)
  assert.equal(notices.sent.length, 0)
})

test('refuses when a new booking landed in the destination slot', async () => {
  const { calendar, executor, moves } = setup()
  calendar.add('walk-in', T + 60 * MIN, T + 75 * MIN, false)
  const op = await executor.apply('op1', 20, moves, T)
  assert.equal(op.state, 'aborted')
  assert.equal(op.note, 'walk-in is in the way')
  assert.equal(calendar.moves, 0)
})

// Partner review M2, finding 2: the walk-in arrives after the precheck, during the writes.
test('a walk-in booked during the writes stops the change before anyone is told', async () => {
  const { calendar, notices, executor, moves } = setup()
  calendar.fault = (_id, call) => {
    if (call === 1) calendar.add('walk-in', T + 60 * MIN, T + 75 * MIN, false)
    return null
  }
  const op = await executor.apply('op1', 20, moves, T)
  assert.equal(op.state, 'aborted')
  assert.equal(op.note, 'walk-in is in the way')
  assert.equal(startOf(calendar, 'anna'), T)
  assert.equal(startOf(calendar, 'ben'), T + 30 * MIN)
  assert.equal(notices.sent.length, 0)
})

test('a conflict halfway puts the first booking back and tells nobody', async () => {
  const { calendar, notices, executor, moves } = setup()
  calendar.fault = id => (id === 'ben' ? 'conflict' : null)
  const op = await executor.apply('op1', 20, moves, T)
  assert.equal(op.state, 'aborted')
  assert.equal(startOf(calendar, 'anna'), T)
  assert.deepEqual(op.items.map(i => i.calendar), ['rolled_back', 'pending'])
  assert.equal(notices.sent.length, 0)
})

test('partner fault 1: a failed undo is reported as needing repair, never as undone', async () => {
  const { calendar, notices, executor, moves } = setup()
  calendar.fault = (id, call) => (id === 'ben' || call >= 3 ? 'conflict' : null)
  const op = await executor.apply('op1', 20, moves, T)
  assert.equal(op.state, 'needs_repair')
  assert.equal(op.items[0].calendar, 'needs_repair')
  assert.match(op.note!, /Fix anna/)
  assert.equal(notices.sent.length, 0)
})

test('partner fault 2: a lost response is reconciled from the calendar, not guessed', async () => {
  const { calendar, notices, executor, moves } = setup()
  calendar.fault = (id, call) => (id === 'anna' && call === 1 ? 'apply-then-throw' : null)
  const op = await executor.apply('op1', 20, moves, T)
  assert.equal(op.state, 'applied')
  assert.equal(calendar.moves, 2, 'no second write for the booking that already moved')
  assert.equal(notices.sent.length, 2)
})

test('a failure before applying is retried once with the same version', async () => {
  const { calendar, executor, moves } = setup()
  calendar.fault = (id, call) => (id === 'anna' && call === 1 ? 'throw' : null)
  const op = await executor.apply('op1', 20, moves, T)
  assert.equal(op.state, 'applied')
  assert.equal(startOf(calendar, 'anna'), T + 20 * MIN)
})

test('partner fault 3: five simultaneous taps produce one change', async () => {
  const { calendar, notices, executor, moves } = setup()
  calendar.latencyMs = 5
  const results = await Promise.all(Array.from({ length: 5 }, () => executor.apply('op1', 20, moves, T)))
  assert.ok(results.every(r => r.state === 'applied'))
  assert.equal(calendar.moves, 2)
  assert.equal(notices.sent.length, 2)
})

test('a restart mid-change unwinds to a known state and tells nobody', async () => {
  const { calendar, notices, journal, moves } = setup()
  journal.claim('op1', 20, moves, T)
  await calendar.move('anna', moves[0].to, moves[0].etag)
  journal.setCalendar('op1', 'anna', 'writing')
  const restarted = new Executor(journal, calendar, notices, clock)
  await restarted.recover()
  // Finishing a stale plan minutes later could be wrong for the day; putting it back is always truthful.
  const op = journal.operation('op1')!
  assert.equal(op.state, 'aborted')
  assert.equal(startOf(calendar, 'anna'), T)
  assert.equal(notices.sent.length, 0)
})

test('a restart after the calendar is done still tells the clients', async () => {
  const { calendar, notices, journal, moves } = setup()
  journal.claim('op1', 20, moves, T)
  for (const m of moves) {
    const r = await calendar.move(m.id, m.to, m.etag)
    journal.setCalendar('op1', m.id, 'written', r.ok ? r.etag : null)
  }
  journal.setOperation('op1', 'applied')
  await new Executor(journal, calendar, notices, clock).recover()
  assert.equal(notices.sent.length, 2)
  await new Executor(journal, calendar, notices, clock).recover()
  assert.equal(notices.sent.length, 2, 'never notifies twice')
})

test('an unknown delivery stays visible instead of being retried blindly', async () => {
  const { notices, executor, moves } = setup()
  notices.fail = id => (id === 'ben' ? 'throw' : null)
  const op = await executor.apply('op1', 20, moves, T)
  assert.deepEqual(op.items.map(i => i.notice), ['sent', 'sending'])
})

test('a client with no linked Telegram is flagged for a manual call', async () => {
  const { journal, executor, moves } = setup()
  journal.enroll('tok-ben-new', 'ben')
  const op = await executor.apply('op1', 20, moves, T)
  assert.equal(op.items[1].notice, 'unreachable')
})

test('only the newest change to a booking can collect a reply', async () => {
  const { journal, executor, moves, calendar } = setup()
  await executor.apply('op1', 20, moves, T)
  const fresh = [...calendar.events.values()]
  const again = moves.map(m => ({ ...m, from: m.to, to: { start: m.to.start + 10 * MIN, end: m.to.end + 10 * MIN }, etag: fresh.find(e => e.id === m.id)!.etag }))
  await executor.apply('op2', 30, again, T + MIN)
  assert.equal(journal.setReply('op1', 'anna', 'accepted'), false)
  assert.equal(journal.setReply('op2', 'anna', 'accepted'), true)
})

test('a forwarded booking link cannot redirect that client\'s notices', () => {
  const { journal } = setup()
  assert.equal(journal.bindClient('tok-anna', 999), null)
  assert.equal(journal.chatFor('anna'), 101)
  assert.equal(journal.bindClient('tok-anna', 101), 'anna', 'the owner can tap their own link again')
})

test('a restart a day later does not announce times that have long passed', async () => {
  const { calendar, notices, journal, moves } = setup()
  journal.claim('op1', 20, moves, T)
  for (const m of moves) {
    const r = await calendar.move(m.id, m.to, m.etag)
    journal.setCalendar('op1', m.id, 'written', r.ok ? r.etag : null)
  }
  await new Executor(journal, calendar, notices, () => T + 24 * 3_600_000).recover()
  assert.equal(notices.sent.length, 0)
  assert.deepEqual(journal.operation('op1')!.items.map(i => i.notice), ['too_late', 'too_late'])
})

test('while the calendar is unreachable, recovery keeps the change open and finishes it later', async () => {
  const { calendar, notices, journal, moves } = setup()
  journal.claim('op1', 20, moves, T)
  await calendar.move('anna', moves[0].to, moves[0].etag)
  journal.setCalendar('op1', 'anna', 'writing')
  const reads = calendar.get.bind(calendar)
  calendar.get = async () => {
    throw new Error('offline')
  }
  await new Executor(journal, calendar, notices, clock).recover()
  assert.equal(journal.operation('op1')!.state, 'applying', 'nothing terminal is written while blind')
  calendar.get = reads
  await new Executor(journal, calendar, notices, clock).recover()
  assert.equal(journal.operation('op1')!.state, 'aborted')
  assert.equal(startOf(calendar, 'anna'), T)
})

test('when the calendar stops answering mid-change, the change stays open and names what to check', async () => {
  const { calendar, executor, moves } = setup()
  calendar.fault = id => (id === 'ben' ? 'throw' : null)
  const reads = calendar.get.bind(calendar)
  let calls = 0
  calendar.get = async id => {
    if (++calls > 2) throw new Error('offline')
    return reads(id)
  }
  const op = await executor.apply('op1', 20, moves, T)
  assert.equal(op.state, 'applying')
  assert.match(op.note!, /Calendar stopped answering\. Retrying\. Check anna, ben/)
})

test("a cascade never lands a client inside another booking's cleanup buffer", async () => {
  const calendar = new FakeCalendar()
  const journal = new Journal(':memory:')
  const ben = calendar.add('ben', T, T + 30 * MIN)
  calendar.add('walk-in', T + 55 * MIN, T + 85 * MIN, false)
  const executor = new Executor(journal, calendar, new FakeNotices(), clock, 10 * MIN)
  const move = { id: 'ben', label: 'ben', from: { start: ben.start, end: ben.end }, to: { start: T + 20 * MIN, end: T + 50 * MIN }, etag: ben.etag }
  const op = await executor.apply('op1', 20, [move], T)
  assert.equal(op.state, 'aborted')
  assert.equal(op.note, 'walk-in is in the way')
})
