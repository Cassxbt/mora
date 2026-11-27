import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Item, Operation } from '../src/journal.ts'
import { bookedText, noticeText, previewLens, statusLens } from '../src/lens.ts'
import type { Appointment, Plan } from '../src/planner.ts'
import { PROFILES } from '../src/profile.ts'

// About ten lines of text fit on the 576x288 lens; anything past that is cut off.
const LENS_LINES = 10
const NAMES = ['Ben', 'Chloe', 'Dan', 'Eve', 'Finn', 'Gia', 'Hugo', 'Ivy', 'Jo']
const min = (n: number) => n * 60_000

function shift(count: number): Plan {
  const moves = NAMES.slice(0, count).map((label, i) => ({
    id: label,
    label,
    from: { start: min(60 + 30 * i), end: min(90 + 30 * i) },
    to: { start: min(80 + 30 * i), end: min(110 + 30 * i) },
  }))
  return { kind: 'shift', readyAt: min(60), moves, spared: [] }
}

const preview = (plan: Plan) => previewLens(plan, undefined, false, () => true, 0, '19:00')

test('the preview names up to six moves, and every line fits on the lens', () => {
  for (let count = 1; count <= 6; count++) {
    const lens = preview(shift(count))
    for (const label of NAMES.slice(0, count)) assert.match(lens, new RegExp(label))
    assert.doesNotMatch(lens, /more/)
    assert.ok(lens.split('\n').length <= LENS_LINES, `${count} moves: ${lens.split('\n').length} lines`)
  }
})

test('past six moves the preview names five, counts the rest, and still fits', () => {
  const lens = preview(shift(9))
  assert.match(lens, /Finn/)
  assert.doesNotMatch(lens, /Gia/)
  assert.match(lens, /\+4 more/)
  assert.ok(lens.split('\n').length <= LENS_LINES)
})

function item(label: string, over: Partial<Item>): Item {
  return {
    opId: 'op',
    eventId: label,
    label,
    fromStart: min(60),
    fromEnd: min(90),
    toStart: min(80),
    toEnd: min(110),
    etagBefore: 'a',
    etagAfter: 'b',
    calendar: 'written',
    notice: 'sent',
    reply: 'declined',
    ...over,
  }
}

function operation(items: Item[]): Operation {
  return { id: 'op', planId: 'p', origin: 'wearer', delayMin: 20, state: 'applied', note: null, createdAt: 0, items }
}

test('a status with many exceptions, today and earlier, still fits on the lens and keeps every count', () => {
  const now = NAMES.map(label => item(label, {}))
  const earlier = NAMES.map(label => item(`${label}2`, { reply: 'call' })).concat(item('Kai', { reply: null }))
  const lens = statusLens(operation(now), earlier, 0)
  assert.ok(lens.split('\n').length <= LENS_LINES, lens)
  assert.match(lens, /Moved 9\. 0 confirmed\./)
  assert.match(lens, /\+5 more/)
  assert.match(lens, /Earlier today: 9 need you, 1 not answered/)
})

test('a short status keeps the full earlier list', () => {
  const lens = statusLens(operation([item('Ben', { reply: 'accepted' })]), [item('Dan', { reply: 'call' })], 0)
  assert.match(lens, /Earlier today:\nDan: no time works, follow up/)
})

test('each profile speaks its own words; the salon stays the default', () => {
  const anna: Appointment = { id: 'anna', label: 'Anna', start: 0, end: min(60), movable: true }
  const ask = (profile?: (typeof PROFILES)[keyof typeof PROFILES]) => previewLens(shift(2), anna, true, () => true, 0, '19:00', profile)
  assert.match(ask(), /Anna in chair\?/)
  assert.match(ask(), /Tap if Anna is in the chair/)
  for (const profile of [PROFILES.interview, PROFILES.calls]) {
    assert.doesNotMatch(ask(profile), /chair/)
    assert.match(ask(profile), /Tap if you're with Anna/)
  }
  assert.match(ask(PROFILES.interview), /With Anna\?/)
  assert.match(ask(PROFILES.calls), /On a call with Anna\?/)
  const slot = { start: min(80), end: min(110) }
  assert.match(noticeText('Sam', min(60), slot, 0, PROFILES.interview), /Your 01:00 interview is now 01:20/)
  assert.match(noticeText('Sam', min(60), slot, 0), /Your 01:00 appointment is now/)
  assert.match(bookedText('Sam', 'Today 01:20', min(110), 0, PROFILES.calls), /Your call with Sam is now Today 01:20/)
})
