// Seeds a test day around "now" on the stylist's calendar and prints each client's Telegram link.
//   npm run seed           create: Anna overran and is still in the chair; Ben and Chloe wait; Dan is later.
//   npm run seed -- clear  delete what the last seed created.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { config } from '../server/src/config.ts'
import { GoogleCalendar } from '../server/src/google.ts'
import { Journal } from '../server/src/journal.ts'

const SEED_FILE = process.env.MORA_SEED_FILE ?? '.seed.json'
const MIN = 60_000

const { client, refreshToken } = config.google()
const calendar = new GoogleCalendar({ ...client, refreshToken }, config.utcOffsetMin)

if (existsSync(SEED_FILE)) {
  for (const id of JSON.parse(readFileSync(SEED_FILE, 'utf8')) as string[]) await calendar.remove(id)
  rmSync(SEED_FILE)
}
if (process.argv[2] === 'clear') process.exit(0)

const journal = new Journal(config.db)
const bot = (await (await fetch(`https://api.telegram.org/bot${config.telegramToken()}/getMe`)).json()) as { result: { username: string } }
const now = Math.floor(Date.now() / (5 * MIN)) * 5 * MIN
const day: Array<[string, number, number, boolean]> = [
  ['Anna', now - 55 * MIN, now - 5 * MIN, false],
  ['Ben', now - 5 * MIN, now + 25 * MIN, true],
  ['Chloe', now + 25 * MIN, now + 55 * MIN, true],
  ['Dan', now + 120 * MIN, now + 150 * MIN, true],
]

// Clients after the chair queue up behind anything already booked (a judge's own booking, say),
// so the seeded day never double-books.
const existing = await calendar.list(now - 2 * 60 * MIN, now + 6 * 60 * MIN)
let cursor = 0
const created: string[] = []
for (const [label, wanted, wantedEnd, linked] of day) {
  let start = Math.max(wanted, cursor)
  const length = wantedEnd - wanted
  for (let clash = true; clash && label !== 'Anna'; ) {
    const blocker = existing.find(e => start < e.end && e.start < start + length)
    clash = blocker !== undefined
    if (blocker) start = blocker.end
  }
  const end = start + length
  cursor = label === 'Anna' ? 0 : end
  const event = await calendar.create(label, { start, end })
  created.push(event.id)
  if (!linked) continue
  const token = randomBytes(12).toString('base64url')
  journal.enroll(token, event.id)
  console.log(`${label.padEnd(6)} https://t.me/${bot.result.username}?start=${token}`)
}
writeFileSync(SEED_FILE, JSON.stringify(created))
console.log(`Seeded ${created.length} bookings. Anna overran; she is still in the chair.`)
