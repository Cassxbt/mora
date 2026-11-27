import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FrontDesk } from '../src/desk.ts'
import { Executor } from '../src/executor.ts'
import { Journal } from '../src/journal.ts'
import { TelegramBot, telegramApi } from '../src/telegram.ts'
import { FakeCalendar } from './fakes.ts'

// The salon is UTC+1: 11:00Z is 12:00 there. The clock sits at 10:00 local.
const at = (hhmm: string) => Date.parse(`2099-01-01T${hhmm}:00+01:00`)
const NOW = at('10:00')
const settings = { utcOffsetMin: 60, opening: '09:00', closing: '19:00', bufferMin: 0, serviceMin: 45 }

type Call = { method: string; params: Record<string, unknown> }
type Buttons = { inline_keyboard: { text: string; callback_data: string }[][] }

// Stands in for api.telegram.org: records every call and feeds scripted updates to the poller.
function fakeTelegram() {
  const calls: Call[] = []
  const updates: unknown[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const method = String(url).split('/').pop()!
    const params = JSON.parse(String(init.body)) as Record<string, unknown>
    calls.push({ method, params })
    // Like the real long poll, an empty getUpdates waits instead of answering at once.
    if (method === 'getUpdates' && updates.length === 0) await new Promise(r => setTimeout(r, 10))
    const result = method === 'getUpdates' ? updates.splice(0) : method === 'sendMessage' ? { message_id: calls.length } : true
    return new Response(JSON.stringify({ ok: true, result }))
  }) as typeof fetch
  return { calls, updates, restore: () => (globalThis.fetch = real) }
}

// Anna's 12:00 was moved to 12:20 by the stylist and she was told on Telegram.
async function salon() {
  const calendar = new FakeCalendar()
  const journal = new Journal(':memory:')
  const anna = calendar.add('anna', at('12:00'), at('12:30'))
  journal.enroll('tok-anna', 'anna')
  journal.bindClient('tok-anna', 101)
  const telegram = fakeTelegram()
  const bot = new TelegramBot('token', journal, 'Sam', 60, () => NOW)
  const executor = new Executor(journal, calendar, bot, () => NOW)
  const desk = new FrontDesk(calendar, executor, journal, settings)
  const move = { id: 'anna', label: 'anna', from: { start: anna.start, end: anna.end }, to: { start: at('12:20'), end: at('12:50') }, etag: anna.etag }
  const op = await executor.apply('a1b2c3d4e5f6', 20, [move], NOW)
  return { calendar, journal, bot, desk, telegram, op }
}

let updateId = 0
const tap = (from: number, data: string) => ({
  update_id: ++updateId,
  callback_query: { id: `q${updateId}`, from: { id: from, first_name: 'Judge' }, data, message: { chat: { id: from }, message_id: 9 } },
})

async function deliver(world: Awaited<ReturnType<typeof salon>>, ...updates: unknown[]): Promise<Call[]> {
  const { bot, desk, telegram } = world
  telegram.calls.length = 0
  telegram.updates.push(...updates)
  bot.start(desk)
  await new Promise(r => setTimeout(r, 60))
  bot.stop()
  return telegram.calls
}

const answers = (calls: Call[]) => calls.filter(c => c.method === 'answerCallbackQuery').map(c => c.params.text)
const lastButtons = (calls: Call[]) => (calls.filter(c => c.method === 'editMessageReplyMarkup').at(-1)?.params.reply_markup as Buttons).inline_keyboard

test('the notice carries the new time and two short, bound reply buttons', async () => {
  const world = await salon()
  world.telegram.restore()
  const sent = world.telegram.calls.find(c => c.method === 'sendMessage')!
  assert.equal(sent.params.chat_id, 101)
  assert.match(String(sent.params.text), /Sam is running about 20 min late\.\nYour 12:00 appointment is now 12:20–12:50\./)
  const buttons = (sent.params.reply_markup as Buttons).inline_keyboard[0]
  assert.deepEqual(buttons.map(b => b.callback_data), [`r:${world.op.id}:0:a`, `r:${world.op.id}:0:d`])
  assert.ok(buttons.every(b => Buffer.byteLength(b.callback_data) <= 64))
})

test("only the booking's own client can answer", async () => {
  const world = await salon()
  const calls = await deliver(world, tap(999, `r:${world.op.id}:0:a`), tap(101, `r:${world.op.id}:0:a`))
  world.telegram.restore()
  assert.deepEqual(answers(calls), ['This booking belongs to someone else.', 'Thanks, sent.'])
  assert.equal(world.journal.operation(world.op.id)!.items[0].reply, 'accepted')
})

test('"Need another time" offers three free times once the stylist is free, then the pick moves the booking', async () => {
  const world = await salon()
  const options = lastButtons(await deliver(world, tap(101, `r:${world.op.id}:0:d`)))
  assert.deepEqual(
    options.map(row => row[0].text),
    ['Today 12:50', 'Today 13:20', 'Today 13:50', 'None of these work'],
  )
  const picked = await deliver(world, tap(101, options[1][0].callback_data))
  world.telegram.restore()
  assert.deepEqual(answers(picked), ['Booked.'])
  assert.equal(world.calendar.events.get('anna')!.start, at('13:20'))
  const latest = world.journal.latestOperation()!
  assert.equal(latest.origin, 'client')
  assert.equal(latest.items[0].reply, 'accepted')
  assert.equal(picked.filter(c => c.method === 'sendMessage').length, 0, 'no second notice for a time they chose')
  const edited = picked.find(c => c.method === 'editMessageText')!
  assert.equal(edited.params.text, 'Booked. Your appointment with Sam is now Today 13:20–13:50.')
})

test('an offer is spent by its first tap; a forwarded button from another chat gets nothing', async () => {
  const world = await salon()
  const options = lastButtons(await deliver(world, tap(101, `r:${world.op.id}:0:d`)))
  const calls = await deliver(world, tap(555, options[0][0].callback_data), tap(101, options[0][0].callback_data), tap(101, options[1][0].callback_data))
  world.telegram.restore()
  assert.deepEqual(answers(calls), ['Already done.', 'Booked.', 'Already done.'])
  assert.equal(world.calendar.events.get('anna')!.start, at('12:50'))
  assert.equal(world.journal.latestOperation()!.origin, 'client', 'the second tap did not undo or replace the booking')
})

test('a time taken in the meantime is refused and fresh times are offered', async () => {
  const world = await salon()
  const options = lastButtons(await deliver(world, tap(101, `r:${world.op.id}:0:d`)))
  world.calendar.add('walk-in', at('12:50'), at('13:20'), false)
  const calls = await deliver(world, tap(101, options[0][0].callback_data))
  world.telegram.restore()
  assert.deepEqual(answers(calls), ['That time just went. Here are the next ones.'])
  assert.equal(lastButtons(calls)[0][0].text, 'Today 13:20')
  assert.equal(world.calendar.events.get('anna')!.start, at('12:20'), 'nothing moved')
  assert.equal(world.journal.latestOperation()!.id, world.op.id, "the client's failed attempt stays off the lens")
})

test('"None of these work" puts a call on the stylist\'s lens', async () => {
  const world = await salon()
  const options = lastButtons(await deliver(world, tap(101, `r:${world.op.id}:0:d`)))
  await deliver(world, tap(101, options.at(-1)![0].callback_data))
  world.telegram.restore()
  assert.equal(world.journal.operation(world.op.id)!.items[0].reply, 'call')
})

test('a forged or malformed button is ignored', async () => {
  const world = await salon()
  const calls = await deliver(world, tap(101, `r:${world.op.id}:7:a`), tap(101, 'r:zz:0:a'), tap(101, 'p:zz:0'))
  world.telegram.restore()
  assert.equal(world.journal.operation(world.op.id)!.items[0].reply, null)
  assert.equal(calls.filter(c => c.method === 'editMessageReplyMarkup').length, 0)
})

const start = (from: number, text: string, firstName = 'Judge') => ({
  update_id: ++updateId,
  message: { chat: { id: from, type: 'private' }, from: { id: from, first_name: firstName }, text },
})
const sentButtons = (calls: Call[]) => (calls.filter(c => c.method === 'sendMessage').at(-1)?.params.reply_markup as Buttons).inline_keyboard

test('a new client books from a QR link, is linked, and later gets the running-late notice', async () => {
  const world = await salon()
  const offered = sentButtons(await deliver(world, start(202, '/start book')))
  assert.deepEqual(offered.map(row => row[0].text), ['Today 10:30', 'Today 11:15', 'Today 12:50', 'None of these work'])
  const booked = await deliver(world, tap(202, offered[1][0].callback_data))
  const event = [...world.calendar.events.values()].find(e => e.label === 'Judge')!
  assert.deepEqual([event.start, event.end, event.movable], [at('11:15'), at('12:00'), true])
  assert.equal(world.journal.chatFor(event.id), 202)
  assert.match(String(booked.find(c => c.method === 'editMessageText')!.params.text), /^Booked with Sam: Today 11:15–12:00\./)

  const executor = new Executor(world.journal, world.calendar, world.bot, () => NOW)
  const move = { id: event.id, label: 'Judge', from: { start: event.start, end: event.end }, to: { start: at('11:30'), end: at('12:15') }, etag: event.etag }
  await executor.apply('b0b0b0b0b0b0', 15, [move], NOW)
  world.telegram.restore()
  const notice = world.telegram.calls.filter(c => c.method === 'sendMessage').at(-1)!
  assert.equal(notice.params.chat_id, 202)
  assert.match(String(notice.params.text), /Your 11:15 appointment is now 11:30–12:15/)
})

test('one upcoming booking per client, and a time taken meanwhile offers fresh ones', async () => {
  const world = await salon()
  const offered = sentButtons(await deliver(world, start(202, '/start book')))
  world.calendar.add('walk-in', at('10:30'), at('11:15'), false)
  const retried = await deliver(world, tap(202, offered[0][0].callback_data))
  assert.deepEqual(answers(retried), ['That time just went. Here are the next ones.'])
  assert.equal(lastButtons(retried)[0][0].text, 'Today 11:15')
  await deliver(world, tap(202, lastButtons(retried)[0][0].callback_data))
  const again = await deliver(world, start(202, '/start book'))
  world.telegram.restore()
  assert.match(String(again.find(c => c.method === 'sendMessage')!.params.text), /already booked with Sam for Today 11:15/)
  assert.equal([...world.calendar.events.values()].filter(e => e.label === 'Judge').length, 1)
})

test('/stop forgets the chat: no more notices, and the stylist is told to call instead', async () => {
  const world = await salon()
  await deliver(world, start(101, '/stop'))
  world.telegram.restore()
  assert.equal(world.journal.chatFor('anna'), null)
  const event = world.calendar.events.get('anna')!
  const executor = new Executor(world.journal, world.calendar, world.bot, () => NOW)
  const move = { id: 'anna', label: 'anna', from: { start: event.start, end: event.end }, to: { start: at('12:40'), end: at('13:10') }, etag: event.etag }
  const op = await executor.apply('c0c0c0c0c0c0', 20, [move], NOW)
  assert.equal(op.items[0].notice, 'unreachable')
})

test('a call that never connected is retried, so a flaky link cannot drop a client\'s free times', async () => {
  const world = await salon()
  world.telegram.restore()
  const real = globalThis.fetch
  let refused = 0
  const calls: string[] = []
  globalThis.fetch = (async (url: string) => {
    const method = String(url).split('/').pop()!
    if (method === 'editMessageReplyMarkup' && refused++ < 2) {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ETIMEDOUT', syscall: 'connect' } })
    }
    calls.push(method)
    if (method === 'getUpdates') {
      await new Promise(r => setTimeout(r, 10))
      return new Response(JSON.stringify({ ok: true, result: updates.splice(0) }))
    }
    return new Response(JSON.stringify({ ok: true, result: true }))
  }) as typeof fetch
  const updates: unknown[] = [tap(101, `r:${world.op.id}:0:d`)]
  world.bot.start(world.desk)
  await new Promise(r => setTimeout(r, 2_500))
  world.bot.stop()
  globalThis.fetch = real
  assert.equal(refused, 3, 'two refused connections, then delivered')
  assert.ok(calls.includes('editMessageReplyMarkup'))
})

test('pressing Start again after /stop resumes messages, and /stop does not reset the booking limit', async () => {
  const world = await salon()
  await deliver(world, start(101, '/stop'))
  assert.equal(world.journal.chatFor('anna'), null)
  assert.equal(world.journal.bindClient('tok-anna', 101), 'anna')
  assert.equal(world.journal.chatFor('anna'), 101)
  for (let i = 0; i < 3; i++) await deliver(world, start(303, '/book'), start(303, '/stop'))
  const fourth = await deliver(world, start(303, '/book'))
  world.telegram.restore()
  assert.match(String(fourth.find(c => c.method === 'sendMessage')!.params.text), /Please wait a minute/)
})

test('a self-booker who sent /stop turns messages back on with a plain Start', async () => {
  const world = await salon()
  await deliver(world, start(101, '/stop'))
  assert.equal(world.journal.chatFor('anna'), null)
  const sent = await deliver(world, start(101, '/start'))
  world.telegram.restore()
  assert.equal(world.journal.chatFor('anna'), 101)
  assert.match(String(sent.find(c => c.method === 'sendMessage')!.params.text), /Messages are back on/)
})

test('scanning the salon QR code after /stop turns messages back on too', async () => {
  const world = await salon()
  await deliver(world, start(101, '/stop'))
  await deliver(world, start(101, '/start book'))
  world.telegram.restore()
  assert.equal(world.journal.chatFor('anna'), 101)
})

test('a 429 is retried once after the wait Telegram names; a long wait is not', async () => {
  const real = globalThis.fetch
  const answers = [{ ok: false, error_code: 429, parameters: { retry_after: 0.01 } }, { ok: true, result: { message_id: 1 } }]
  let calls = 0
  globalThis.fetch = (async () => new Response(JSON.stringify(answers[calls++] ?? { ok: false, error_code: 500 }))) as typeof fetch
  try {
    const call = telegramApi('token', () => new AbortController().signal)
    assert.equal((await call('sendMessage', {})).ok, true)
    assert.equal(calls, 2)
    calls = 0
    answers[0] = { ok: false, error_code: 429, parameters: { retry_after: 60 } }
    assert.equal((await call('sendMessage', {})).error_code, 429, 'a minute-long wait is an outage, not a pause')
    assert.equal(calls, 1)
  } finally {
    globalThis.fetch = real
  }
})
