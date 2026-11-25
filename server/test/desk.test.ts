import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FrontDesk } from '../src/desk.ts'
import { Executor } from '../src/executor.ts'
import { Journal } from '../src/journal.ts'
import { FakeCalendar, FakeNotices } from './fakes.ts'

const at = (hhmm: string) => Date.parse(`2099-01-01T${hhmm}:00+01:00`)
const NOW = at('10:00')
const settings = { utcOffsetMin: 60, opening: '09:00', closing: '19:00', bufferMin: 0, serviceMin: 45 }
const slot = { start: at('12:00'), end: at('12:45') }

function world() {
  const calendar = new FakeCalendar()
  const journal = new Journal(':memory:')
  const desk = new FrontDesk(calendar, new Executor(journal, calendar, new FakeNotices(), () => NOW), journal, settings)
  return { calendar, journal, desk }
}

// Partner review M2, finding 3: the process dies after Google accepted the event.
test('a self-booking interrupted after the calendar accepted it is linked to its client on recovery', async () => {
  const { calendar, journal, desk } = world()
  journal.reserveBooking('tok-1', 77, slot, NOW)
  const event = await calendar.create('Sam', slot, 'tok-1')
  await desk.recover(NOW + 60_000)
  assert.equal(journal.chatFor(event.id), null, 'a create may still be in flight: too early to settle')
  await desk.recover(NOW + 3 * 60_000)
  assert.equal(journal.chatFor(event.id), 77)
  assert.equal(journal.lastClientActivity().selfBooking, NOW, 'the proof page shows when the last self-booking happened')
  assert.deepEqual(journal.unsettledBookings(Infinity), [])
})

test('a reservation whose event never reached the calendar is dropped, and the client can book again', async () => {
  const { journal, desk } = world()
  journal.reserveBooking('tok-2', 78, slot, NOW)
  const blocked = await desk.openBooking(78, NOW)
  assert.equal(blocked.kind, 'already')
  await desk.recover(NOW + 3 * 60_000)
  assert.deepEqual(journal.unsettledBookings(Infinity), [])
  assert.equal((await desk.openBooking(78, NOW + 3 * 60_000)).kind, 'offer')
})

test('a lost reply to create finds the event by its booking token, not by name and time', async () => {
  const { calendar, journal, desk } = world()
  const offer = await desk.openBooking(79, NOW)
  assert.equal(offer.kind, 'offer')
  if (offer.kind !== 'offer') return
  const create = calendar.create.bind(calendar)
  calendar.create = async (...args) => {
    await create(...args)
    throw new Error('response lost')
  }
  const result = await desk.book(offer.offer.id, 0, 79, 'Sam', NOW)
  assert.equal(result.kind, 'booked')
  const created = [...calendar.events.values()].filter(e => e.booking)
  assert.equal(created.length, 1)
  assert.equal(journal.chatFor(created[0].id), 79)
})

test('a create Google refused outright drops the reservation, so the client can book again at once', async () => {
  const { calendar, journal, desk } = world()
  const offer = await desk.openBooking(80, NOW)
  assert.equal(offer.kind, 'offer')
  if (offer.kind !== 'offer') return
  calendar.create = async () => {
    throw Object.assign(new Error('Calendar 403: forbidden'), { definite: true })
  }
  await assert.rejects(desk.book(offer.offer.id, 0, 80, 'Sam', NOW))
  assert.deepEqual(journal.unsettledBookings(Infinity), [])
  assert.equal((await desk.openBooking(80, NOW + 5_000)).kind, 'offer')
})

test('a chat that sent /stop while its booking was being saved stays muted once it is linked', async () => {
  const { calendar, journal, desk } = world()
  journal.reserveBooking('tok-3', 81, slot, NOW)
  const event = await calendar.create('Sam', slot, 'tok-3')
  journal.muteChat(81)
  await desk.recover(NOW + 3 * 60_000)
  assert.equal(journal.chatFor(event.id), null)
  assert.equal(journal.unmuteChat(81), true)
  assert.equal(journal.chatFor(event.id), 81)
})

// Partner review M3: a walk-in lands in the slot while the self-booking is being created.
test('a walk-in booked during a self-booking takes the slot; the client is offered the next times', async () => {
  const { calendar, journal, desk } = world()
  const offer = await desk.openBooking(82, NOW)
  assert.equal(offer.kind, 'offer')
  if (offer.kind !== 'offer') return
  const picked = offer.offer.slots[0]
  const create = calendar.create.bind(calendar)
  calendar.create = async (...args) => {
    calendar.add('walk-in', picked.start, picked.end, false)
    return create(...args)
  }
  const result = await desk.book(offer.offer.id, 0, 82, 'Sam', NOW)
  assert.equal(result.kind, 'offer')
  assert.deepEqual([...calendar.events.values()].filter(e => e.booking), [])
  assert.equal(journal.eventsFor(82).length, 0)
  assert.deepEqual(journal.unsettledBookings(Infinity), [])
})
