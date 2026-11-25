import { config } from './config.ts'
import { FrontDesk } from './desk.ts'
import { Executor } from './executor.ts'
import { GoogleCalendar } from './google.ts'
import { serve } from './http.ts'
import { Journal } from './journal.ts'
import { Mora } from './mora.ts'
import { TelegramBot } from './telegram.ts'
import { OpenAITranscriber } from './voice.ts'

const journal = new Journal(config.db)
const { client, refreshToken } = config.google()
const calendar = new GoogleCalendar({ ...client, refreshToken }, config.utcOffsetMin)
const bot = new TelegramBot(config.telegramToken(), journal, config.stylist, config.utcOffsetMin)
const executor = new Executor(journal, calendar, bot, Date.now, config.bufferMin * 60_000)
const mora = new Mora(calendar, executor, journal, config)
const desk = new FrontDesk(calendar, executor, journal, config)

// Recovery retries until the calendar answers: a booking left mid-change must not wait for a reboot.
const RECOVER_EVERY_MS = 60_000
const recover = () =>
  Promise.all([executor.recover(), desk.recover(Date.now())]).catch(error => console.error('recovery deferred', error))
await recover()
setInterval(recover, RECOVER_EVERY_MS)
bot.start(desk)
// Voice is optional: without a key the server still runs, and the glasses fall back to swipes and presets.
const voice = (() => {
  try {
    return new OpenAITranscriber(config.openaiKey())
  } catch {
    console.warn('No .keys/openai_key: voice is off')
    return null
  }
})()
serve(mora, config.port, { deviceKey: config.deviceKey(), pairCode: config.pairCode }, voice)
console.log(`Mora on :${config.port} · pairing code ${config.pairCode}`)
