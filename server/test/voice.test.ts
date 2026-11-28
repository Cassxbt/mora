import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseDelay, sounds } from '../src/voice.ts'

test('spoken delays become minutes late', () => {
  const cases: Array<[string, number]> = [
    ['twenty minutes', 20],
    ['Twenty minutes.', 20],
    ['20 min', 20],
    ['running 15 late', 15],
    ["I'm running about ten minutes late", 10],
    ['half an hour', 30],
    ['quarter of an hour', 15],
    ['an hour', 60],
    ['one hour', 60],
    ['an hour and a half', 90],
    ['forty five', 45],
    ['forty-five minutes', 45],
    ['five', 5],
    ['1 hour 15', 75],
  ]
  for (const [said, minutes] of cases) assert.deepEqual(parseDelay(said), { late: minutes }, said)
})

test('a spoken clock time means free at that time', () => {
  assert.deepEqual(parseDelay('free at 3:40'), { freeAt: '15:40', exact: false })
  assert.deepEqual(parseDelay('free at four'), { freeAt: '16:00', exact: false })
  assert.deepEqual(parseDelay('ready at 11:15'), { freeAt: '11:15', exact: false })
  assert.deepEqual(parseDelay('free at 9:30'), { freeAt: '09:30', exact: false })
})

test('anything else is not guessed at', () => {
  for (const said of ['', 'hello', 'move everyone', 'cancel Anna', 'zero minutes', 'five hundred minutes', 'twenty five people']) {
    assert.equal(parseDelay(said), null, said)
  }
})

test('more natural phrasings are understood', () => {
  const cases: Array<[string, unknown]> = [
    ['ninety minutes', { late: 90 }],
    ['sixty minutes', { late: 60 }],
    ['two and a half hours', { late: 150 }],
    ['free at 3 pm', { freeAt: '15:00', exact: true }],
    ['free at 3 p.m.', { freeAt: '15:00', exact: true }],
    ['half past four', null],
    ['free at half past four', { freeAt: '16:30', exact: false }],
    ['free at four thirty', { freeAt: '16:30', exact: false }],
    ['at 7', { freeAt: '19:00', exact: false }],
    ['free at 10 am', { freeAt: '10:00', exact: true }],
    ["I'll be free at four", { freeAt: '16:00', exact: false }],
    ["I should be done by 3:40", { freeAt: '15:40', exact: false }],
    ['in twenty minutes', { late: 20 }],
    ["I'll be free in 25 minutes", { late: 25 }],
    ['15m', { late: 15 }],
    ['3:30 pm', { freeAt: '15:30', exact: true }],
    ['free at quarter to four', { freeAt: '15:45', exact: false }],
    ['quarter to four', null],
    ['half past four', null],
  ]
  for (const [said, heard] of cases) assert.deepEqual(parseDelay(said), heard, said)
})

test('negations and the transcription prompt itself are never read as a time', () => {
  for (const said of ['-20 minutes', 'minus twenty', "I am not free at 3", 'minutes, hour, half, quarter, running late, free', 'move Anna at 7', 'free at 13 pm']) {
    assert.equal(parseDelay(said), null, said)
  }
})

test('silence and slips never reach the transcription service', () => {
  assert.equal(sounds(Buffer.alloc(32_000)), false, 'one second of silence')
  const short = Buffer.alloc(4_000)
  for (let i = 0; i < short.length; i += 2) short.writeInt16LE(8_000, i)
  assert.equal(sounds(short), false, 'loud but too short')
  const speech = Buffer.alloc(32_000)
  for (let i = 0; i < speech.length; i += 2) speech.writeInt16LE(i % 4 ? 2_000 : -2_000, i)
  assert.equal(sounds(speech), true)
  // Four seconds held, a half-second phrase in the middle: still speech.
  const held = Buffer.alloc(128_000)
  for (let i = 60_000; i < 76_000; i += 2) held.writeInt16LE(i % 4 ? 600 : -600, i)
  assert.equal(sounds(held), true)
})

test('an explicit am or pm is kept, and a 24-hour time is exact', () => {
  assert.deepEqual(parseDelay('free at 8 am'), { freeAt: '08:00', exact: true })
  assert.deepEqual(parseDelay('free at 8 pm'), { freeAt: '20:00', exact: true })
  assert.deepEqual(parseDelay('free at 16:30'), { freeAt: '16:30', exact: true })
})
