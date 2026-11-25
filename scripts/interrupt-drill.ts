// Live crash drill: approves a plan against the real calendar and kills the process right after
// the first booking moves. Start the server afterwards; it must put that booking back and say so.
//   npm run drill:interrupt -- <freeAt ISO>
import { config } from '../server/src/config.ts'
import { Executor, type CalendarPort } from '../server/src/executor.ts'
import { GoogleCalendar } from '../server/src/google.ts'
import { Journal } from '../server/src/journal.ts'
import { Mora } from '../server/src/mora.ts'
import { TelegramBot } from '../server/src/telegram.ts'

const journal = new Journal(config.db)
const { client, refreshToken } = config.google()
const google = new GoogleCalendar({ ...client, refreshToken }, config.utcOffsetMin)

const crashing: CalendarPort = {
  get: id => google.get(id),
  list: (from, to) => google.list(from, to),
  create: (label, slot) => google.create(label, slot),
  remove: id => google.remove(id),
  move: async (id, to, etag) => {
    const result = await google.move(id, to, etag)
    console.log(`moved ${id} (${result.ok ? 'written' : 'refused'}), now crashing before the next write`)
    process.exit(1)
  },
}

const bot = new TelegramBot(config.telegramToken(), journal, config.stylist, config.utcOffsetMin)
const mora = new Mora(crashing, new Executor(journal, crashing, bot), journal, config)
const now = Date.now()
const preview = await mora.preview(now, { freeAt: Date.parse(process.argv[2]) })
console.log(preview.lens)
await mora.commit(now, preview.planId, preview.freeAt, preview.chair)
