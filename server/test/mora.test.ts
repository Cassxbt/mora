import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Executor } from '../src/executor.ts'
import { Journal } from '../src/journal.ts'
import { statusLens } from '../src/lens.ts'
import { Mora } from '../src/mora.ts'
import { FakeCalendar, FakeNotices } from './fakes.ts'

const at = (hhmm: string) => Date.parse(`2026-11-27T${hhmm}:00+01:00`)

function salon() {
  const calendar = new FakeCalendar()
  const notices = new FakeNotices()
  const journal = new Journal(':memory:')
  calendar.add('Anna', at('10:00'), at('11:00'))
  calendar.add('Ben', at('11:00'), at('11:30'))
  calendar.add('Chloe', at('11:30'), at('12:00'))
  calendar.add('Dan', at('13:00'), at('14:00'))
  for (const id of ['Ben', 'Chloe']) {
    journal.enroll(`t-${id}`, id)
    journal.bindClient(`t-${id}`, id.length)
  }
  const executor = new Executor(journal, calendar, notices, () => at('09:00'))
  const mora = new Mora(calendar, executor, journal, { utcOffsetMin: 60, closing: '19:00', bufferMin: 0 })
  return { calendar, notices, journal, mora }
}

test('overrun at 11:07: Anna assumed in chair, free at 11:10 by default', async () => {
  const { mora } = salon()
  const preview = await mora.preview(at('11:07'))
  assert.equal(preview.chair, 'Anna')
  assert.equal(preview.confirmChair, true, 'Ben could be in the chair instead, so the wearer is asked')
  assert.deepEqual(preview.chairOptions, ['Anna', 'Ben'])
  assert.equal(preview.freeAt, at('11:10'))
})

test('free at 11:20: Ben and Chloe move, Dan is spared, and the lens says so', async () => {
  const { mora } = salon()
  const preview = await mora.preview(at('11:07'), { freeAt: at('11:20') , sure: true })
  assert.ok(preview.canSend)
  assert.match(preview.lens, /FREE AT 11:20 {3}Anna in chair/)
  assert.match(preview.lens, /Move 2 - spare 1/)
  assert.match(preview.lens, /11:00 > 11:20  Ben/)
})

test('a tap applies exactly the previewed plan and the lens then shows only what needs the wearer', async () => {
  const { mora, calendar, notices, journal } = salon()
  const preview = await mora.preview(at('11:07'), { freeAt: at('11:20') , sure: true })
  const result = await mora.commit(at('11:08'), preview.planId, preview.freeAt, preview.chair, true)
  assert.ok('op' in result && result.op.state === 'applied')
  assert.equal(calendar.events.get('Chloe')!.start, at('11:50'))
  assert.equal(calendar.events.get('Dan')!.start, at('13:00'))
  assert.equal(notices.sent.length, 2)
  journal.setReply(preview.planId, 'Ben', 'accepted')
  journal.setReply(preview.planId, 'Chloe', 'declined')
  assert.equal(mora.status(at('11:09')).lens, 'Moved 2. 1 confirmed.\n\nChloe: choosing another time')
})

test('a tap on an out-of-date preview writes nothing and returns the fresh one', async () => {
  const { mora, calendar } = salon()
  const preview = await mora.preview(at('11:07'), { freeAt: at('11:20') , sure: true })
  calendar.touch('Chloe')
  const result = await mora.commit(at('11:08'), preview.planId, preview.freeAt, preview.chair, true)
  assert.ok('stale' in result)
  assert.equal(calendar.moves, 0)
})

test('a repeated tap replays the same operation', async () => {
  const { mora, calendar } = salon()
  const preview = await mora.preview(at('11:07'), { freeAt: at('11:20') , sure: true })
  await mora.commit(at('11:08'), preview.planId, preview.freeAt, preview.chair, true)
  const again = await mora.commit(at('11:09'), preview.planId, preview.freeAt, preview.chair, true)
  assert.ok('op' in again)
  assert.equal(calendar.moves, 2)
})

test('the lens refuses past closing and names the client who would not fit', async () => {
  const { mora } = salon()
  const preview = await mora.preview(at('11:07'), { freeAt: at('18:40') })
  assert.equal(preview.canSend, false)
  assert.match(preview.lens, /CLOSING 19:00: Ben won't fit/)
  assert.match(preview.lens, /Nothing will be sent/)
})

test('switching the chair to Ben leaves Ben alone', async () => {
  const { mora } = salon()
  const preview = await mora.preview(at('11:07'), { freeAt: at('11:40'), chair: 'Ben' })
  assert.match(preview.lens, /Ben in chair/)
  assert.match(preview.lens, /Move 1 - spare 1/)
  assert.ok(!/  Ben$/m.test(preview.lens))
  assert.equal(preview.freeAt, at('11:40'))
})

test('a preview left open past its time comes back fresh instead of moving anyone into the past', async () => {
  const { mora, calendar } = salon()
  const preview = await mora.preview(at('11:07'), { freeAt: at('11:10') , sure: true })
  const result = await mora.commit(at('11:12'), preview.planId, preview.freeAt, preview.chair, true)
  assert.ok('stale' in result && result.stale.freeAt === at('11:15'))
  assert.equal(calendar.moves, 0)
})

test('the "Running 20 late" preset counts from the chair\'s scheduled end', async () => {
  const { mora } = salon()
  const preview = await mora.preview(at('11:07'), { late: 20 })
  assert.equal(preview.freeAt, at('11:20'))
  assert.equal(preview.moving, 2)
})

test('the lens reopens on what still needs the wearer, and lets go once everyone confirmed', async () => {
  const { mora, journal } = salon()
  assert.equal(mora.status(at('11:00')).live, false)
  const preview = await mora.preview(at('11:07'), { freeAt: at('11:20') , sure: true })
  await mora.commit(at('11:08'), preview.planId, preview.freeAt, preview.chair, true)
  assert.equal(mora.status(at('11:09')).live, true)
  journal.setReply(preview.planId, 'Ben', 'accepted')
  journal.setReply(preview.planId, 'Chloe', 'accepted')
  assert.equal(mora.status(at('11:09')).live, false)
})

test('calendar titles are cleaned and shortened before they reach the lens', async () => {
  const { mora, calendar } = salon()
  calendar.events.set('Ben', { ...calendar.events.get('Ben')!, label: 'Ben\u2019s braids \u2728 + wash and long trim' })
  const preview = await mora.preview(at('11:07'), { freeAt: at('11:20') , sure: true })
  assert.match(preview.lens, /11:00 > 11:20  Bens braids \+$/m)
})

test('an unanswered booking drops off the lens once its time has passed', async () => {
  const { mora, journal } = salon()
  const preview = await mora.preview(at('11:07'), { freeAt: at('11:20') , sure: true })
  await mora.commit(at('11:08'), preview.planId, preview.freeAt, preview.chair, true)
  journal.setReply(preview.planId, 'Chloe', 'declined')
  assert.match(mora.status(at('11:30')).lens, /Chloe: choosing another time/)
  assert.equal(mora.status(at('12:30')).live, false)
})

test('"free at 8" said in the afternoon means 8 tonight, which is past closing and refused', async () => {
  const { mora } = salon()
  const preview = await mora.previewHeard(at('15:00'), { freeAt: '08:00', exact: false })
  assert.equal(preview?.freeAt, at('20:00'))
  assert.equal(preview?.canSend, false)
})

test('a change stopped minutes ago reopens on the lens, then lets go', async () => {
  const { mora, calendar } = salon()
  const preview = await mora.preview(at('11:07'), { freeAt: at('11:20') , sure: true })
  calendar.fault = id => (id === 'Chloe' ? 'conflict' : null)
  const result = await mora.commit(at('11:08'), preview.planId, preview.freeAt, preview.chair, true)
  assert.ok('op' in result && result.op.state === 'aborted')
  assert.equal(mora.status(at('11:12')).live, true)
  assert.match(mora.status(at('11:12')).lens, /Nothing moved\. Nothing sent\./)
  assert.equal(mora.status(at('11:30')).live, false)
})

// Partner review M2, finding 1, through the normal preview path.
test('a long overrun: the lens asks who is in the chair, and naming Anna keeps Ben in the queue', async () => {
  const calendar = new FakeCalendar()
  const journal = new Journal(':memory:')
  calendar.add('Anna', at('10:00'), at('10:30'))
  calendar.add('Ben', at('10:30'), at('10:45'))
  calendar.add('Chloe', at('10:45'), at('11:15'))
  const mora = new Mora(calendar, new Executor(journal, calendar, new FakeNotices()), journal, { utcOffsetMin: 60, closing: '19:00', bufferMin: 0 })
  const guess = await mora.preview(at('10:50'))
  assert.deepEqual(guess.chairOptions, ['Ben', 'Anna', 'Chloe'])
  assert.match(guess.lens, /Ben in chair\?/)
  assert.equal(guess.canSend, false)
  assert.equal(guess.confirmChair, true)
  const unconfirmed = await mora.preview(at('10:50'), { chair: 'Anna', freeAt: at('11:00') })
  assert.match(unconfirmed.lens, /Tap if Anna is in the chair/)
  const anna = await mora.preview(at('10:50'), { chair: 'Anna', freeAt: at('11:00'), sure: true })
  assert.equal(anna.canSend, true)
  assert.match(anna.lens, /Anna in chair\n/)
  assert.match(anna.lens, /Move 2 - spare 0/)
  assert.match(anna.lens, /10:30 > 11:00 {2}Ben\n10:45 > 11:15 {2}Chloe/)
})

test('a lunch break after the cascade is not counted as a spared client', async () => {
  const calendar = new FakeCalendar()
  const journal = new Journal(':memory:')
  calendar.add('Anna', at('10:00'), at('11:00'))
  calendar.add('Ben', at('11:00'), at('11:30'))
  calendar.add('Lunch', at('12:00'), at('13:00'), false)
  const mora = new Mora(calendar, new Executor(journal, calendar, new FakeNotices()), journal, { utcOffsetMin: 60, closing: '19:00', bufferMin: 0 })
  const preview = await mora.preview(at('11:07'), { freeAt: at('11:10') , sure: true })
  assert.match(preview.lens, /Move 1 - spare 0/)
})

// Partner review M2, finding 4: "free at 8 am" said at 15:00 became 20:00.
test('a spoken time with am or pm is never moved to the other half of the day', async () => {
  const { mora } = salon()
  assert.equal(await mora.previewHeard(at('15:00'), { freeAt: '08:00', exact: true }), null)
  assert.equal((await mora.previewHeard(at('15:00'), { freeAt: '08:00', exact: false }))!.freeAt, at('20:00'))
  assert.equal((await mora.previewHeard(at('09:00'), { freeAt: '10:00', exact: true }))!.freeAt, at('10:00'))
})

test('a client who picks a time tomorrow shows as tomorrow on the lens', () => {
  const journal = new Journal(':memory:')
  const { opId } = journal.claim('p1', 0, [{ id: 'Chloe', label: 'Chloe', from: { start: at('16:00'), end: at('16:30') }, to: { start: at('09:00') + 86_400_000, end: at('09:30') + 86_400_000 }, etag: '"1"' }], at('15:00'), 'client')
  journal.setOperation(opId, 'applied')
  assert.match(statusLens(journal.operation(opId), [], 60), /Chloe picked tomorrow 09:00 instead/)
})

test('after a long overrun, "running 10 late" and "running 20 late" still differ', async () => {
  const calendar = new FakeCalendar()
  const journal = new Journal(':memory:')
  calendar.add('Anna', at('10:00'), at('10:30'))
  calendar.add('Ben', at('11:00'), at('11:30'))
  const mora = new Mora(calendar, new Executor(journal, calendar, new FakeNotices()), journal, { utcOffsetMin: 60, closing: '19:00', bufferMin: 0 })
  assert.equal((await mora.preview(at('10:50'), { late: 10 })).freeAt, at('11:00'))
  assert.equal((await mora.preview(at('10:50'), { late: 20 })).freeAt, at('11:10'))
})

test('a client whose slot still runs before the chair is a block, so the preview refuses instead of the write', async () => {
  const calendar = new FakeCalendar()
  const journal = new Journal(':memory:')
  calendar.add('Anna', at('10:00'), at('11:00'))
  calendar.add('Ben', at('10:30'), at('10:45'))
  calendar.add('Chloe', at('10:45'), at('11:15'))
  const mora = new Mora(calendar, new Executor(journal, calendar, new FakeNotices()), journal, { utcOffsetMin: 60, closing: '19:00', bufferMin: 0 })
  const preview = await mora.preview(at('10:50'), { chair: 'Ben', freeAt: at('10:55'), sure: true })
  assert.equal(preview.canSend, false)
  assert.match(preview.lens, /Anna 10:00 is fixed/)
})

test('an exact time said within its own minute is not refused as passed', async () => {
  const { mora } = salon()
  const preview = await mora.previewHeard(at('15:00') + 20_000, { freeAt: '15:00', exact: true })
  assert.notEqual(preview, null)
})

test('the server refuses to send an uncertain chair the wearer never confirmed', async () => {
  const calendar = new FakeCalendar()
  const journal = new Journal(':memory:')
  calendar.add('Anna', at('10:00'), at('10:30'))
  calendar.add('Ben', at('10:30'), at('10:45'))
  calendar.add('Chloe', at('10:45'), at('11:15'))
  const mora = new Mora(calendar, new Executor(journal, calendar, new FakeNotices()), journal, { utcOffsetMin: 60, closing: '19:00', bufferMin: 0 })
  const sure = await mora.preview(at('10:50'), { chair: 'Anna', freeAt: at('11:00'), sure: true })
  const unconfirmed = await mora.commit(at('10:50'), sure.planId, sure.freeAt, 'Anna')
  assert.ok('stale' in unconfirmed)
  assert.equal(calendar.moves, 0)
  const confirmed = await mora.commit(at('10:50'), sure.planId, sure.freeAt, 'Anna', true)
  assert.ok('op' in confirmed && confirmed.op.state === 'applied')
})

// Partner review M3: Anna has left and Ben is being served. The guess must never be sent unasked.
test('with Anna gone and Ben in the chair, nothing is sent until the wearer says who is in it', async () => {
  const { mora, calendar } = salon()
  const guess = await mora.preview(at('11:07'), { late: 20 })
  assert.equal(guess.canSend, false)
  assert.match(guess.lens, /Tap if Anna is in the chair/)
  assert.ok('stale' in (await mora.commit(at('11:07'), guess.planId, guess.freeAt, guess.chair)))
  const ben = await mora.preview(at('11:07'), { late: 20, chair: 'Ben', sure: true })
  assert.match(ben.lens, /Move 1/)
  assert.doesNotMatch(ben.lens, / Ben$/m)
  const result = await mora.commit(at('11:07'), ben.planId, ben.freeAt, 'Ben', true)
  assert.ok('op' in result)
  assert.deepEqual(result.op.items.map(i => i.eventId), ['Chloe'])
  assert.equal(calendar.events.get('Ben')!.start, at('11:00'))
})

test('an explicit "8 am" said at 08:00:20 previews 08:00, never 20:00', async () => {
  const { mora } = salon()
  const preview = await mora.previewHeard(at('08:00') + 20_000, { freeAt: '08:00', exact: true })
  assert.notEqual(preview, null)
  assert.ok(preview!.freeAt < at('08:10'))
})

test('a spoken time that has already passed is reported, never quietly turned into now', async () => {
  const { mora } = salon()
  assert.equal(await mora.previewHeard(at('15:30'), { freeAt: '14:00', exact: false }), null)
  assert.equal(await mora.previewHeard(at('13:30'), { freeAt: '12:30', exact: false }), null)
  assert.ok(await mora.previewHeard(at('15:30'), { freeAt: '16:00', exact: false }))
})

test('a spoken delay keeps the chair the wearer already confirmed', async () => {
  const { mora } = salon()
  const asked = await mora.previewHeard(at('11:07'), { late: 20 }, 'Anna')
  assert.equal(asked!.confirmChair, true)
  const kept = await mora.previewHeard(at('11:07'), { late: 20 }, 'Anna', true)
  assert.equal(kept!.confirmChair, false)
  assert.equal(kept!.canSend, true)
})
