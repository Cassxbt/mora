import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chairCandidates, defaultFreeAt, openSlots, plan, waiting, type Appointment } from '../src/planner.ts'

const at = (hhmm: string) => Date.parse(`2026-11-27T${hhmm}:00Z`)
const appt = (id: string, from: string, to: string, movable = true): Appointment => ({
  id,
  start: at(from),
  end: at(to),
  movable,
  label: id,
})
const rules = { closingAt: at('19:00'), bufferMs: 0 }

test('a gap in the day absorbs the delay: move 1, spare 2', () => {
  const day = [appt('anna', '11:00', '11:30'), appt('ben', '12:00', '13:00'), appt('chloe', '14:00', '15:00')]
  const result = plan(day, at('11:20'), rules)
  assert.equal(result.kind, 'shift')
  assert.deepEqual(result.kind === 'shift' && result.moves.map(m => [m.id, m.to.start, m.to.end]), [['anna', at('11:20'), at('11:50')]])
  assert.deepEqual(result.kind === 'shift' && result.spared, ['ben', 'chloe'])
})

test('back-to-back bookings cascade until the delay runs out', () => {
  const day = [appt('anna', '11:00', '11:30'), appt('ben', '11:30', '12:00'), appt('chloe', '12:30', '13:00')]
  const result = plan(day, at('11:20'), rules)
  assert.equal(result.kind, 'shift')
  if (result.kind !== 'shift') return
  assert.deepEqual(result.moves.map(m => m.id), ['anna', 'ben'])
  assert.equal(result.moves[1].to.start, at('11:50'))
  assert.deepEqual(result.spared, ['chloe'])
})

test('cleanup buffer between moved clients is respected', () => {
  const day = [appt('anna', '11:00', '11:30'), appt('ben', '11:40', '12:10')]
  const result = plan(day, at('11:20'), { ...rules, bufferMs: 10 * 60_000 })
  assert.equal(result.kind === 'shift' && result.moves[1].to.start, at('12:00'))
})

test('refuses rather than push a client past closing time', () => {
  const day = [appt('anna', '18:00', '18:45')]
  const result = plan(day, at('18:30'), rules)
  assert.equal(result.kind, 'refused')
  assert.equal(result.kind === 'refused' && result.reason, 'closing')
  assert.equal(result.kind === 'refused' && result.blockedBy.id, 'anna')
})

test('refuses rather than move a block Mora does not own', () => {
  const day = [appt('anna', '11:00', '11:30'), appt('dentist', '11:30', '12:00', false)]
  const result = plan(day, at('11:20'), rules)
  assert.equal(result.kind === 'refused' && result.reason, 'fixed')
  assert.equal(result.kind === 'refused' && result.blockedBy.id, 'dentist')
})

test('no delay, no moves', () => {
  const day = [appt('anna', '11:00', '11:30')]
  const result = plan(day, at('11:00'), rules)
  assert.deepEqual(result, { kind: 'shift', readyAt: at('11:00'), moves: [], spared: ['anna'] })
})

test('when the last client overran, Mora assumes they are still in the chair', () => {
  const day = [appt('anna', '10:00', '11:00'), appt('ben', '11:00', '11:30'), appt('chloe', '12:00', '12:30')]
  const [chair, alternative] = chairCandidates(day, at('11:07'))
  assert.equal(chair.id, 'anna')
  assert.equal(alternative.id, 'ben')
  assert.deepEqual(waiting(day, chair, at('11:07')).map(a => a.id), ['ben', 'chloe'])
  assert.deepEqual(waiting(day, alternative, at('11:07')).map(a => a.id), ['chloe'])
  assert.equal(defaultFreeAt(chair, at('11:07')), at('11:10'))
})

test('mid-service, the chair is the booking in progress and free-at defaults to its end', () => {
  const day = [appt('anna', '10:00', '11:00'), appt('ben', '11:00', '11:30')]
  const candidates = chairCandidates(day, at('10:50'))
  assert.deepEqual(candidates.map(a => a.id), ['anna'])
  assert.equal(defaultFreeAt(candidates[0], at('10:50')), at('11:00'))
})

test('between clients, nobody is in the chair', () => {
  const day = [appt('anna', '09:00', '09:30'), appt('ben', '11:00', '11:30')]
  assert.deepEqual(chairCandidates(day, at('10:40')), [])
  assert.deepEqual(waiting(day, undefined, at('10:40')).map(a => a.id), ['ben'])
})

test('invariants hold across 2000 random days', () => {
  let seed = 7
  const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % n)
  for (let run = 0; run < 2000; run++) {
    const day: Appointment[] = []
    let t = at('09:00')
    for (let i = 0; i < 1 + rand(7); i++) {
      t += rand(4) * 15 * 60_000
      const length = (1 + rand(6)) * 15 * 60_000
      day.push({ id: `a${i}`, start: t, end: t + length, movable: rand(8) > 0, label: `a${i}` })
      t += length
    }
    const ready = at('09:00') + rand(48) * 10 * 60_000
    const result = plan(day, ready, { closingAt: at('19:00'), bufferMs: rand(3) * 5 * 60_000 })
    if (result.kind === 'refused') {
      assert.ok(day.includes(result.blockedBy) && result.blockedBy.start < Math.max(ready, result.blockedBy.end))
      continue
    }
    const byId = new Map(day.map(a => [a.id, a]))
    let previousEnd = -Infinity
    for (const move of result.moves) {
      const original = byId.get(move.id)!
      assert.ok(original.movable, 'never moves a fixed block')
      assert.equal(move.to.end - move.to.start, original.end - original.start, 'keeps the service length')
      assert.ok(move.to.start > original.start, 'only moves later, and only when reached')
      assert.ok(move.to.start >= ready && move.to.start >= previousEnd, 'no overlap with the delay or each other')
      assert.ok(move.to.end <= at('19:00'), 'never past closing')
      previousEnd = move.to.end
    }
    for (const id of result.spared) assert.ok(byId.get(id)!.start >= previousEnd, 'spared clients are genuinely clear')
    // Anything neither moved nor spared is a fixed block that was over before it could matter.
    const accounted = new Set([...result.moves.map(m => m.id), ...result.spared])
    for (const block of day.filter(a => !accounted.has(a.id))) {
      assert.ok(!block.movable, 'every client is moved or spared')
      assert.ok(block.end <= ready, 'a passed block is over before the wearer is free')
      for (const move of result.moves) assert.ok(move.to.start >= block.end || move.to.end <= block.start, 'no move lands on it')
    }
  }
})

test('open slots skip bookings, keep the buffer, never overlap, and stop at closing', () => {
  const day = [appt('anna', '11:00', '12:00'), appt('ben', '12:30', '13:00'), appt('chloe', '14:00', '18:30'), appt('me', '10:00', '10:30')]
  const hours = [{ opensAt: at('09:00'), closesAt: at('19:00') }]
  const slots = openSlots(day, { duration: 30 * 60_000, earliest: at('10:05'), hours, bufferMs: 10 * 60_000, stepMs: 5 * 60_000, limit: 5, ignore: 'me' })
  assert.deepEqual(
    slots.map(s => [s.start, s.end]),
    [
      [at('10:05'), at('10:35')],
      [at('13:10'), at('13:40')],
    ],
  )
})

test('open slots roll over to the next day when today is full', () => {
  const today = [{ opensAt: at('09:00'), closesAt: at('19:00') }]
  const tomorrow = { opensAt: at('09:00') + 86_400_000, closesAt: at('19:00') + 86_400_000 }
  const slots = openSlots([appt('anna', '09:00', '19:00')], {
    duration: 60 * 60_000,
    earliest: at('09:00'),
    hours: [...today, tomorrow],
    bufferMs: 0,
    stepMs: 15 * 60_000,
    limit: 2,
    ignore: 'x',
  })
  assert.deepEqual(slots.map(s => s.start), [tomorrow.opensAt, tomorrow.opensAt + 3_600_000])
})

// Partner review M2, finding 1: Anna overran past Ben's whole slot while Ben waited.
test('a long overrun keeps the client whose slot ran out while they waited', () => {
  const day = [appt('anna', '10:00', '10:30'), appt('ben', '10:30', '10:45'), appt('chloe', '10:45', '11:15')]
  const now = at('10:50')
  assert.deepEqual(chairCandidates(day, now).map(a => a.id), ['ben', 'anna', 'chloe'])
  const anna = day[0]
  assert.deepEqual(waiting(day, anna, now).map(a => a.id), ['ben', 'chloe'])
  const result = plan(waiting(day, anna, now), at('11:00'), rules)
  assert.equal(result.kind, 'shift')
  if (result.kind !== 'shift') return
  assert.deepEqual(result.moves.map(m => [m.id, m.to.start]), [['ben', at('11:00')], ['chloe', at('11:15')]])
})

test('with Ben already served, only Chloe is waiting', () => {
  const day = [appt('anna', '10:00', '10:30'), appt('ben', '10:30', '10:45'), appt('chloe', '10:45', '11:15')]
  assert.deepEqual(waiting(day, day[1], at('10:50')).map(a => a.id), ['chloe'])
})

test('a fixed block that is over before the wearer is free never refuses the plan', () => {
  // Found by an independent review: a stand-up still running at 10:15 blocked a delay to 11:20.
  const standup = appt('Standup', '09:30', '10:30', false)
  const anna = appt('Anna', '10:00', '11:00')
  const ben = appt('Ben', '11:00', '11:30')
  const result = plan(waiting([standup, anna, ben], anna, at('10:15')), at('11:20'), rules)
  assert.equal(result.kind, 'shift')
  assert.deepEqual(result.kind === 'shift' && result.moves.map(m => [m.id, m.to.start]), [['Ben', at('11:20')]])
})

test('an earlier client whose slot ends before the wearer is free does not block the chair', () => {
  const zoe = appt('Zoe', '09:30', '10:30')
  const anna = appt('Anna', '10:00', '11:00')
  const ben = appt('Ben', '11:00', '11:30')
  const result = plan(waiting([zoe, anna, ben], anna, at('10:15')), at('11:20'), rules)
  assert.equal(result.kind, 'shift')
})

test('a fixed block still running when the wearer is free still refuses', () => {
  const standup = appt('Standup', '09:30', '11:30', false)
  const anna = appt('Anna', '10:00', '11:00')
  const ben = appt('Ben', '11:00', '11:30')
  const result = plan(waiting([standup, anna, ben], anna, at('10:15')), at('11:20'), rules)
  assert.equal(result.kind, 'refused')
})
