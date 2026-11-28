import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot, events, PREVIEW, server } from './device.mjs'

const MENU = { late20: 2, voice: 6 }
const SPEECH = 16_000 // half a second of 16 kHz 16-bit mono

test('a tap arms a 3 s countdown that sends exactly the plan on the lens, once', async () => {
  const glasses = await boot()
  assert.equal(glasses.shown(), 'PREVIEW')
  await glasses.advance(800)
  await glasses.send(events.tap())
  assert.match(glasses.shown(), /Sending to 2 in 3s/)
  await glasses.advance(2900)
  assert.equal(glasses.commits().length, 0)
  await glasses.advance(200)
  assert.equal(glasses.commits().length, 1)
  assert.deepEqual(JSON.parse(glasses.commits()[0].body), { planId: 'aaaaaaaaaaaa', freeAt: 5_000_000, chair: 'anna', sure: false })
  glasses.shutdown()
})

test('a second tap stops the send', async () => {
  const glasses = await boot()
  await glasses.advance(800)
  await glasses.send(events.tap())
  await glasses.advance(1000)
  await glasses.send(events.tap())
  await glasses.advance(10_000)
  assert.equal(glasses.commits().length, 0)
  assert.equal(glasses.shown(), 'PREVIEW')
  glasses.shutdown()
})

test('opening the menu, closing the app or double-tapping all cancel a pending send', async () => {
  for (const interrupt of [events.menuOpened(), events.appClosed(), events.doubleTap()]) {
    const glasses = await boot()
    await glasses.advance(800)
    await glasses.send(events.tap())
    await glasses.send(interrupt)
    await glasses.advance(10_000)
    assert.equal(glasses.commits().length, 0, JSON.stringify(interrupt))
    glasses.shutdown()
  }
})

test('quick swipes add up and are planned once', async () => {
  const glasses = await boot()
  await glasses.advance(800)
  for (let i = 0; i < 3; i++) await glasses.send(events.swipeDown())
  await glasses.advance(1000)
  const previews = glasses.requests.filter(r => r.path.startsWith('/preview?'))
  assert.equal(previews.length, 2, 'the first preview at boot, then one for the settled swipes')
  assert.match(previews[1].path, new RegExp(`freeAt=${5_000_000 + 15 * 60_000}`))
  glasses.shutdown()
})

test('a tap while a new time is still being planned does nothing', async () => {
  const glasses = await boot({ route: server({ '/preview': () => ({ latency: 600, json: PREVIEW({ planId: 'bbbbbbbbbbbb', lens: 'NEW' }) }) }) })
  await glasses.advance(1500)
  await glasses.send(events.swipeDown())
  await glasses.advance(400)
  await glasses.send(events.tap())
  await glasses.advance(5000)
  assert.equal(glasses.commits().length, 0)
  assert.equal(glasses.shown(), 'NEW')
  glasses.shutdown()
})

test('only a real tap can arm a send: motion data, exit reasons and unknown events cannot', async () => {
  const glasses = await boot()
  await glasses.advance(800)
  for (const noise of [events.imu(), events.exitCode(), { sysEvent: { eventType: 99 } }]) await glasses.send(noise)
  await glasses.advance(5000)
  assert.equal(glasses.commits().length, 0)
  await glasses.send(events.bareTap())
  await glasses.advance(3100)
  assert.equal(glasses.commits().length, 1, 'a tap the SDK delivers without an eventType still counts')
  glasses.shutdown()
})

test('hold to talk: the mic opens on press, the audio is sent on release, and the heard time is previewed', async () => {
  const heard = PREVIEW({ planId: 'cccccccccccc', lens: 'HEARD 20' })
  const glasses = await boot({ route: server({ '/hear': () => ({ json: { heard: { late: 20 }, preview: heard } }) }) })
  await glasses.advance(800)
  await glasses.send(events.hold())
  assert.deepEqual(glasses.mic, ['on:0'])
  assert.match(glasses.shown(), /Listening/)
  await glasses.send(events.audio(Array(SPEECH).fill(1)))
  await glasses.send(events.release())
  await glasses.advance(200)
  assert.deepEqual(glasses.mic, ['on:0', 'off'])
  const hear = glasses.requests.find(r => r.path.startsWith('/hear'))
  assert.equal(hear.contentType, 'application/octet-stream')
  assert.equal(hear.body.length, SPEECH)
  assert.equal(glasses.shown(), 'HEARD 20')
  assert.equal(glasses.commits().length, 0, 'speech never sends by itself')
  glasses.shutdown()
})

test('a slip of the finger sends no audio, and closing the app mid-sentence closes the mic', async () => {
  const glasses = await boot()
  await glasses.advance(800)
  await glasses.send(events.hold())
  await glasses.send(events.audio([1, 2, 3]))
  await glasses.send(events.release())
  assert.equal(glasses.requests.filter(r => r.path.startsWith('/hear')).length, 0)
  await glasses.send(events.hold())
  await glasses.send(events.appClosed())
  assert.deepEqual(glasses.mic, ['on:0', 'off', 'on:0', 'off'])
  glasses.shutdown()
})

test('"Say how late" keeps listening through the menu closing, then sends what it heard', async () => {
  const glasses = await boot({ route: server({ '/hear': () => ({ json: { heard: { late: 30 }, preview: PREVIEW({ lens: 'HEARD 30' }) } }) }) })
  await glasses.advance(800)
  await glasses.send(events.menuOpened())
  await glasses.send(events.menu(MENU.voice))
  await glasses.send(events.menuClosed())
  await glasses.send(events.audio(Array(SPEECH).fill(1)))
  assert.deepEqual(glasses.mic, ['on:0'], 'the menu closing is not the app leaving')
  await glasses.advance(4200)
  assert.deepEqual(glasses.mic, ['on:0', 'off'])
  assert.equal(glasses.shown(), 'HEARD 30')
  glasses.shutdown()
})

test('a tap while listening finishes listening and can never arm a send', async () => {
  const glasses = await boot({ route: server({ '/hear': () => ({ status: 503, json: {} }) }) })
  await glasses.advance(800)
  await glasses.send(events.hold())
  await glasses.send(events.audio(Array(SPEECH).fill(1)))
  await glasses.advance(800)
  await glasses.send(events.tap())
  await glasses.advance(5000)
  assert.equal(glasses.commits().length, 0)
  assert.ok(glasses.lens.some(screen => /Voice is unavailable\.\nSwipe to set the time\./.test(screen)), 'the wearer is told')
  assert.equal(glasses.shown(), 'PREVIEW', 'and the plan comes back')
  glasses.shutdown()
})

test('"Running 20 late" asks for that preset', async () => {
  const glasses = await boot()
  await glasses.send(events.menu(MENU.late20))
  assert.ok(glasses.requests.some(r => r.path.includes('late=20')))
  glasses.shutdown()
})

test("after a lost reply, the lens never shows an older change's result as this one's", async () => {
  const glasses = await boot({
    route: server({
      '/commit': () => ({ status: 502, json: {} }),
      '/status': () => ({ json: { lens: 'Moved 2. 2 confirmed.', live: false, op: { planId: 'oldoldoldold' } } }),
    }),
  })
  await glasses.advance(800)
  await glasses.send(events.tap())
  await glasses.advance(6000)
  assert.match(glasses.shown(), /no record of this change/)
  glasses.shutdown()
})

test('an unpaired device tells the wearer how to pair, and nothing overwrites it', async () => {
  const glasses = await boot({ route: () => ({ status: 401, json: {} }) })
  await glasses.advance(5000)
  assert.match(glasses.shown(), /Pair Mora first/)
  assert.equal(glasses.page['#pair'].hidden, false)
  glasses.shutdown()
})

test('when the chair is uncertain, the first tap confirms who is in it and never sends', async () => {
  const preview = path =>
    path.includes('sure=1') ? { json: PREVIEW({ lens: 'CONFIRMED' }) } : { json: PREVIEW({ canSend: false, confirmChair: true, lens: 'ANNA?' }) }
  const glasses = await boot({ route: server({ '/preview': (_body, path) => preview(path) }) })
  await glasses.advance(800)
  assert.equal(glasses.shown(), 'ANNA?')
  await glasses.send(events.tap())
  await glasses.advance(800)
  assert.equal(glasses.shown(), 'CONFIRMED')
  assert.equal(glasses.commits().length, 0)
  await glasses.send(events.tap())
  await glasses.advance(3200)
  assert.equal(glasses.commits().length, 1)
  glasses.shutdown()
})

test('a confirmed chair is sent with the change, then forgotten for the next delay', async () => {
  const preview = path =>
    path.includes('sure=1') ? { json: PREVIEW({ lens: 'CONFIRMED' }) } : { json: PREVIEW({ canSend: false, confirmChair: true, lens: 'ANNA?' }) }
  const glasses = await boot({ route: server({ '/preview': (_body, path) => preview(path) }) })
  await glasses.advance(800)
  await glasses.send(events.tap())
  await glasses.advance(800)
  await glasses.send(events.tap())
  await glasses.advance(3200)
  assert.equal(JSON.parse(glasses.commits()[0].body).sure, true)
  await glasses.advance(1000)
  await glasses.send(events.menu(2))
  await glasses.advance(1000)
  const last = glasses.requests.filter(r => r.path.startsWith('/preview?')).at(-1)
  assert.doesNotMatch(last.path, /sure=1/)
  glasses.shutdown()
})

test('a tap on a plan with nothing to send says so, then the plan comes back', async () => {
  const glasses = await boot({ route: server({ '/preview': () => ({ json: PREVIEW({ canSend: false, moving: 0, lens: 'ON TIME' }) }) }) })
  await glasses.advance(800)
  await glasses.send(events.tap())
  assert.match(glasses.shown(), /Nothing to send/)
  await glasses.advance(2000)
  assert.equal(glasses.shown(), 'ON TIME')
  assert.equal(glasses.commits().length, 0)
  glasses.shutdown()
})

test('a swipe that cannot change anything still answers: at the earliest time, and on the status screen', async () => {
  const atNow = await boot({ route: server({ '/preview': () => ({ json: PREVIEW({ freeAt: Date.now() }) }) }) })
  await atNow.advance(800)
  await atNow.send(events.swipeUp())
  assert.match(atNow.shown(), /earlier than now/)
  await atNow.advance(2000)
  assert.equal(atNow.shown(), 'PREVIEW')
  atNow.shutdown()

  const status = await boot({ route: server({ '/status': () => ({ json: { lens: 'STATUS', live: true, op: null } }) }) })
  await status.advance(800)
  await status.send(events.swipeDown())
  assert.match(status.shown(), /Tap to plan a new delay/)
  await status.advance(2000)
  assert.equal(status.shown(), 'STATUS')
  status.shutdown()
})

test('a send can always be stopped: at once, or after a swipe during the countdown', async () => {
  const quick = await boot()
  await quick.advance(800)
  await quick.send(events.tap())
  await quick.advance(300)
  await quick.send(events.tap())
  await quick.advance(10_000)
  assert.equal(quick.commits().length, 0, 'a stop 300 ms after arming still stops')
  quick.shutdown()

  const glasses = await boot()
  await glasses.advance(800)
  await glasses.send(events.tap())
  await glasses.send(events.swipeDown())
  await glasses.send(events.tap())
  await glasses.advance(10_000)
  assert.equal(glasses.commits().length, 0)
  glasses.shutdown()
})

test('a swipe toward earlier says so when the plan is already at the earliest five-minute mark', async () => {
  const mark = () => Math.ceil(Date.now() / 300_000) * 300_000
  const glasses = await boot({ route: server({ '/preview': () => ({ json: PREVIEW({ freeAt: mark() }) }) }) })
  await glasses.advance(800)
  await glasses.send(events.swipeUp())
  assert.match(glasses.shown(), /earlier than now/)
  glasses.shutdown()
})

test('coming back to the page or back online re-reads the day', async () => {
  const glasses = await boot()
  await glasses.advance(800)
  const reads = () => glasses.requests.filter(r => r.path.startsWith('/preview') || r.path.startsWith('/status')).length
  const before = reads()
  glasses.hidden()
  await glasses.visible()
  await glasses.advance(200)
  assert.equal(reads(), before + 1)
  await glasses.online()
  await glasses.advance(200)
  assert.equal(reads(), before + 2)
  glasses.shutdown()
})

test('an unpaired device answers every gesture with the pairing step, and never opens the mic', async () => {
  const glasses = await boot({ route: () => ({ status: 401, json: {} }) })
  await glasses.advance(5000)
  assert.equal(glasses.page['#pair'].hidden, false)
  await glasses.send(events.tap())
  assert.match(glasses.shown(), /pairing code/)
  await glasses.send(events.hold())
  assert.deepEqual(glasses.mic, [], 'no microphone before pairing')
  await glasses.send(events.release())
  glasses.shutdown()
})

const TEN = 'FREE AT 10:35   With Anna\nMove 6 - spare 0\n\n1\n2\n3\n4\n5\n6\nTap to send   Scroll to adjust'
const lines = text => text.split('\n').length

test('notices never push a full preview past ten lines', async () => {
  const one = PREVIEW({ chairOptions: ['anna'], lens: TEN })
  const glasses = await boot({
    route: server({
      '/preview': () => ({ json: one }),
      '/hear': () => ({ status: 503, json: {} }),
      '/commit': () => ({ json: { stale: PREVIEW({ lens: TEN }) } }),
    }),
  })
  await glasses.advance(800)
  await glasses.send(events.menu(4))
  assert.ok(lines(glasses.shown()) <= 10, glasses.shown())
  await glasses.advance(2000)
  await glasses.send(events.hold())
  await glasses.send(events.audio(Array(SPEECH).fill(1)))
  await glasses.send(events.release())
  await glasses.advance(300)
  assert.ok(lines(glasses.shown()) <= 10, glasses.shown())
  await glasses.advance(2000)
  await glasses.send(events.tap())
  await glasses.advance(3500)
  assert.ok(glasses.lens.every(screen => lines(screen) <= 10), 'every screen fits')
  glasses.shutdown()
})

test('after a lost reply, a fresh plan the wearer asked for is never overwritten by the old check', async () => {
  let commits = 0
  const glasses = await boot({
    route: server({
      '/commit': () => (commits++, { status: 502, json: {} }),
      '/status': () => ({ json: { lens: 'STATUS', live: false, op: null } }),
      '/preview': () => ({ json: PREVIEW({ lens: commits ? 'FRESH' : 'PREVIEW' }) }),
    }),
  })
  await glasses.advance(800)
  await glasses.send(events.tap())
  await glasses.advance(3200)
  assert.match(glasses.shown(), /Cannot reach Mora/)
  await glasses.advance(800)
  await glasses.send(events.tap())
  await glasses.advance(5000)
  assert.equal(glasses.shown(), 'FRESH')
  glasses.shutdown()
})

test('speaking a time keeps the chair the wearer confirmed', async () => {
  const preview = path => (path.includes('sure=1') ? { json: PREVIEW({ lens: 'CONFIRMED' }) } : { json: PREVIEW({ canSend: false, confirmChair: true, lens: 'ANNA?' }) })
  const glasses = await boot({ route: server({ '/preview': (_b, path) => preview(path), '/hear': () => ({ json: { heard: { late: 20 }, preview: PREVIEW({ lens: 'HEARD' }) } }) }) })
  await glasses.advance(800)
  await glasses.send(events.tap())
  await glasses.advance(800)
  await glasses.send(events.hold())
  await glasses.send(events.audio(Array(SPEECH).fill(1)))
  await glasses.send(events.release())
  await glasses.advance(300)
  assert.match(glasses.requests.find(r => r.path.startsWith('/hear')).path, /sure=1/)
  glasses.shutdown()
})

test('a tap while a notice covers the plan shows the plan first, and never sends what was hidden', async () => {
  const glasses = await boot({ route: server({ '/commit': () => ({ json: { stale: PREVIEW({ planId: 'bbbbbbbbbbbb', lens: 'NEW PLAN' }) } }) }) })
  await glasses.advance(800)
  await glasses.send(events.tap())
  await glasses.advance(3200)
  assert.match(glasses.shown(), /Day changed/)
  await glasses.send(events.tap())
  assert.equal(glasses.shown(), 'NEW PLAN', 'the first tap reveals the new plan')
  await glasses.advance(5000)
  assert.equal(glasses.commits().length, 1, 'nothing more was sent')
  glasses.shutdown()
})

test('when a notice clears, the plan underneath gets the full reading time before a tap can send it', async () => {
  const glasses = await boot({ route: server({ '/commit': () => ({ json: { stale: PREVIEW({ planId: 'bbbbbbbbbbbb', lens: 'NEW PLAN' }) } }) }) })
  await glasses.advance(800)
  await glasses.send(events.tap())
  await glasses.advance(3200)
  assert.match(glasses.shown(), /Day changed/)
  await glasses.advance(1500)
  assert.equal(glasses.shown(), 'NEW PLAN')
  await glasses.advance(50)
  await glasses.send(events.tap())
  assert.doesNotMatch(glasses.shown(), /Sending/, 'a tap 50 ms after the plan reappears does not arm')
  glasses.shutdown()
})

test('once a plan is sent, a hold with no speech never brings it back as if it were new', async () => {
  let sent = false
  const glasses = await boot({
    route: server({
      '/commit': () => ((sent = true), { json: { op: { planId: 'aaaaaaaaaaaa' } } }),
      '/status': () => ({ json: sent ? { lens: 'STATUS', live: true, op: { planId: 'aaaaaaaaaaaa' } } : { lens: 'IDLE', live: false, op: null } }),
    }),
  })
  await glasses.advance(800)
  await glasses.send(events.tap())
  await glasses.advance(3500)
  assert.equal(glasses.shown(), 'STATUS')
  await glasses.send(events.hold())
  await glasses.send(events.release())
  await glasses.advance(1000)
  assert.notEqual(glasses.shown(), 'PREVIEW', 'the plan already sent is not shown again')
  glasses.shutdown()
})
