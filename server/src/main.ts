import { existsSync, readFileSync } from 'node:fs'
import { config } from './config.ts'
import { FrontDesk } from './desk.ts'
import { Executor } from './executor.ts'
import { GoogleCalendar } from './google.ts'
import { salon, serve } from './http.ts'
import { Journal } from './journal.ts'
import { Mora } from './mora.ts'
import { Sandboxes } from './sandbox.ts'
import { TelegramBot, telegramApi } from './telegram.ts'
import { OpenAITranscriber } from './voice.ts'

const journal = new Journal(config.db)
const { client, refreshToken } = config.google()
const calendar = new GoogleCalendar({ ...client, refreshToken }, config.utcOffsetMin)
const bot = new TelegramBot(config.telegramToken(), journal, config.stylist, config.utcOffsetMin, Date.now, config.profile)
const executor = new Executor(journal, calendar, bot, Date.now, config.bufferMin * 60_000)
const mora = new Mora(calendar, executor, journal, config)
const desk = new FrontDesk(calendar, executor, journal, config)

// Recovery retries until the calendar answers: a booking left mid-change must not wait for a reboot.
const RECOVER_EVERY_MS = 60_000
let lastRecovery: { at: number; ok: boolean } | null = null
const recover = () =>
  Promise.all([executor.recover(), desk.recover(Date.now())])
    .then(() => (lastRecovery = { at: Date.now(), ok: true }))
    .catch(error => {
      lastRecovery = { at: Date.now(), ok: false }
      console.error('recovery deferred', error)
    })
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
// Judge sandboxes need their own bot; without its token the rest of Mora runs as before.
// The bot's username comes from Telegram itself, so a Start link can never name someone else's bot.
const sandboxes = await (async () => {
  const token = config.demoToken()
  if (!token) {
    console.warn('No .keys/telegram_token_demo: judge sandboxes are off')
    return null
  }
  const me = await telegramApi(token, () => new AbortController().signal)('getMe', {}).catch(() => null)
  const bot = (me?.result as { username?: string } | undefined)?.username ?? config.demoBot
  const boxes = new Sandboxes({ token, bot, site: config.site, reservedCode: config.pairCode })
  boxes.start()
  setInterval(() => boxes.sweep(), 60_000)
  console.log(`Judge sandboxes on, through @${bot}`)
  return boxes
})()
// What the public proof page can see: which commit runs, and whether each provider answers right now.
// Checked at most every 30 seconds, so the page cannot be used to hammer Google or Telegram.
const revision = existsSync('REVISION') ? readFileSync('REVISION', 'utf8').trim() : 'dev'
const startedAt = Date.now()
const HEALTH_TTL_MS = 30_000
let health: { at: number; body: Promise<unknown> } | null = null
// Each provider gets 5 seconds and one retry, so a single dropped packet does not show as an outage.
const CHECK_TIMEOUT_MS = 5_000
const attempt = (name: string, check: () => Promise<unknown>) =>
  Promise.race([check(), new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), CHECK_TIMEOUT_MS))]).then(
    result => result !== false,
    error => (console.warn(`health: ${name} failed`, error instanceof Error ? error.message : error), false),
  )
const timed = async (name: string, check: () => Promise<unknown>) => {
  const start = Date.now()
  const ok = (await attempt(name, check)) || (await attempt(name, check))
  return { ok, ms: Date.now() - start }
}
const checkHealth = async () => ({
  revision,
  startedAt,
  checkedAt: Date.now(),
  calendar: await timed('calendar', () => calendar.list(Date.now(), Date.now() + 60_000)),
  telegram: await timed('telegram', () => bot.alive()),
  demoBot: sandboxes ? await timed('demo bot', () => sandboxes.alive()) : null,
  voice: voice !== null,
  recovery: lastRecovery,
  clients: journal.lastClientActivity(),
  sandboxes: sandboxes?.size ?? null,
})
const currentHealth = () => {
  if (!health || Date.now() - health.at > HEALTH_TTL_MS) health = { at: Date.now(), body: checkHealth() }
  return health.body
}

serve(salon(mora, { deviceKey: config.deviceKey(), pairCode: config.pairCode }), config.port, voice, Date.now, currentHealth, sandboxes)
console.log(`Mora on :${config.port} · pairing code ${config.pairCode}`)
