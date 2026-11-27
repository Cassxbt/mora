import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Sandboxes } from '../src/sandbox.ts'

const NOW = Date.parse('2026-11-27T21:43:00Z')
const MIN = 60_000

type Call = { method: string; params: Record<string, unknown> }

// Stands in for api.telegram.org and records what the demo bot sends.
function fakeTelegram() {
  const calls: Call[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ method: String(url).split('/').pop()!, params: JSON.parse(String(init.body)) })
    return new Response(JSON.stringify({ ok: true, result: { message_id: calls.length } }))
  }) as typeof fetch
  return { calls, sent: (chat: number) => calls.filter(c => c.method === 'sendMessage' && c.params.chat_id === chat), restore: () => (globalThis.fetch = real) }
}

let updateId = 0
const start = (chat: number, token: string) => ({ update_id: ++updateId, message: { chat: { id: chat, type: 'private' }, from: { id: chat }, text: `/start ${token}` } })
const tap = (chat: number, data: string) => ({ update_id: ++updateId, callback_query: { id: `q${updateId}`, from: { id: chat }, data, message: { chat: { id: chat }, message_id: 1 } } })

function sandboxes(now = () => NOW) {
  return new Sandboxes({ token: 'demo-token', bot: 'MoraDemoBot', site: 'https://mora.test', now, simulatedReplyMs: 5 })
}

test("a new sandbox is Sam's mid-morning: 25 minutes late moves Ben, the judge and Chloe, and spares Dan", async () => {
  const session = sandboxes().open('interview')!
  const preview = await session.mora.preview(NOW, { late: 25 })
  assert.equal(preview.canSend, true)
  assert.equal(preview.moving, 3)
  assert.match(preview.lens, /^FREE AT 10:\d\d   With Anna$/m)
  assert.match(preview.lens, /Ben\n.*Guest\n.*Chloe/)
  assert.match(preview.lens, /spare 1/)
  assert.match(session.startLink, /^https:\/\/t\.me\/MoraDemoBot\?start=[\w-]{8,}$/)
})

test('two sandboxes never see each other', async () => {
  const boxes = sandboxes()
  const one = boxes.open('studio')!
  const two = boxes.open('studio')!
  assert.notEqual(one.key, two.key)
  assert.notEqual(one.code, two.code)
  const preview = await one.mora.preview(NOW, { late: 25 })
  await one.mora.commit(NOW, preview.planId, preview.freeAt, preview.chair, false)
  assert.equal(two.mora.status(NOW).op, null)
  assert.equal(boxes.mora(one.key), one.mora)
  assert.equal(boxes.keyForCode(two.code), two.key)
})

test("the judge's Start joins their sandbox; the delay reaches their phone and the simulated clients confirm", async () => {
  const telegram = fakeTelegram()
  try {
    const boxes = sandboxes()
    const session = boxes.open('studio')!
    await boxes.handle(start(501, session.startLink.split('=')[1]))
    assert.match(String(telegram.sent(501)[0].params.text), /appointment/)
    const preview = await session.mora.preview(NOW, { late: 25 })
    await session.mora.commit(NOW, preview.planId, preview.freeAt, preview.chair, false)
    const notice = telegram.sent(501)[1]
    assert.match(String(notice.params.text), /Sam is running about 25 min late/)
    await new Promise(r => setTimeout(r, 40))
    assert.match(session.mora.status(NOW).lens, /2 confirmed/)
    assert.match(session.mora.status(NOW).lens, /1 not answered yet/)
    const accept = (notice.params.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0][0].callback_data
    await boxes.handle(tap(501, accept))
    assert.match(session.mora.status(NOW).lens, /Moved 3\. 3 confirmed\./)
  } finally {
    telegram.restore()
  }
})

test('a Start link belongs to the first person who opens it', async () => {
  const telegram = fakeTelegram()
  try {
    const boxes = sandboxes()
    const session = boxes.open('studio')!
    const token = session.startLink.split('=')[1]
    await boxes.handle(start(501, token))
    await boxes.handle(start(777, token))
    assert.match(String(telegram.sent(777)[0].params.text), /already linked to someone else/)
    const preview = await session.mora.preview(NOW, { late: 25 })
    await session.mora.commit(NOW, preview.planId, preview.freeAt, preview.chair, false)
    assert.equal(telegram.sent(777).length, 1, 'the second person is never told about the judge booking')
  } finally {
    telegram.restore()
  }
})

test('an unknown or expired link, or a stray message, gets a way back to the demo', async () => {
  const telegram = fakeTelegram()
  try {
    const boxes = sandboxes()
    await boxes.handle(start(600, 'nope'))
    await boxes.handle({ update_id: ++updateId, message: { chat: { id: 601, type: 'private' }, text: 'hello' } })
    for (const chat of [600, 601]) assert.match(String(telegram.sent(chat)[0].params.text), /https:\/\/mora\.test\/try/)
  } finally {
    telegram.restore()
  }
})

test('sandboxes are capped and expire when idle', () => {
  let now = NOW
  const boxes = sandboxes(() => now)
  const first = boxes.open('studio')!
  for (let i = 1; i < 50; i++) assert.ok(boxes.open('studio'))
  assert.equal(boxes.open('studio'), null, 'full')
  now += 31 * MIN
  boxes.sweep()
  assert.equal(boxes.mora(first.key), null)
  assert.ok(boxes.open('studio'))
})
