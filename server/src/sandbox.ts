import { randomBytes, randomInt } from 'node:crypto'
import { FrontDesk } from './desk.ts'
import { Executor, type NoticePort } from './executor.ts'
import { Journal, type Item } from './journal.ts'
import { clock } from './lens.ts'
import { MemoryCalendar } from './memory.ts'
import { Mora } from './mora.ts'
import { PROFILES, type ProfileName } from './profile.ts'
import { pollUpdates, telegramApi, TelegramBot, type TelegramCall, type Update } from './telegram.ts'

// A private demo day for each judge. The planner, executor, front desk, journal and Telegram bot are
// the production code; only the calendar is held in memory, with Google's conditional-write rules.
// Telegram is real: the judge's own phone gets the notice and answers it.

const MAX_SESSIONS = 50
const IDLE_MS = 30 * 60_000
// When every seat is taken, a sandbox nobody has touched for this long gives way to a new judge.
const EVICT_AFTER_MS = 5 * 60_000
// A sandbox is a demo, not a transcription service.
const HEARS_PER_SANDBOX = 30
const MIN = 60_000
const STEP = 5 * MIN
// Sam's day always reads mid-morning, so a judge at midnight gets the same working day as one at noon.
const SAM_STARTS_AT_MIN = 10 * 60
const SAM = 'Sam'
// The other waiting clients are simulated, and say so on the demo page. They confirm on their own,
// a few seconds apart, so the lens shows a real day settling while the judge decides.
const SIMULATED = { Ben: -1, Chloe: -2, Dan: -3 } as const

export type SandboxSession = {
  key: string
  code: string
  startLink: string
  profile: ProfileName
  mora: Mora
}

type Session = SandboxSession & {
  start: string
  bot: TelegramBot
  journal: Journal
  executor: Executor
  guestEvent: string
  hears: number
  timers: Set<ReturnType<typeof setTimeout>>
  seenAt: number
  utcOffsetMin: number
  guest: { start: number; end: number }
}

export type SandboxOptions = {
  token: string
  bot: string
  site: string
  now?: () => number
  simulatedReplyMs?: number
  // The real salon's pairing code: a sandbox must never hand it out.
  reservedCode?: string
}

export class Sandboxes {
  readonly #options: Required<Omit<SandboxOptions, 'reservedCode'>> & Pick<SandboxOptions, 'reservedCode'>
  readonly #api: TelegramCall
  readonly #byKey = new Map<string, Session>()
  readonly #byStart = new Map<string, Session>()
  readonly #byChat = new Map<number, Session>()
  #running = false
  #stopping = new AbortController()

  constructor(options: SandboxOptions) {
    this.#options = { now: Date.now, simulatedReplyMs: 3000, ...options }
    this.#api = telegramApi(options.token, () => this.#stopping.signal)
  }

  get size(): number {
    return this.#byKey.size
  }

  open(profile: ProfileName): SandboxSession | null {
    this.sweep()
    const now = this.#options.now()
    if (this.#byKey.size >= MAX_SESSIONS) {
      const stalest = [...this.#byKey.values()].reduce((a, b) => (b.seenAt < a.seenAt ? b : a))
      if (now - stalest.seenAt < EVICT_AFTER_MS) return null
      this.#close(stalest)
    }
    const utcOffsetMin = samsOffset(now)
    const calendar = new MemoryCalendar()
    const journal = new Journal(':memory:')
    const settings = { utcOffsetMin, opening: '09:00', closing: '19:00', bufferMin: 0, serviceMin: 30, profile: PROFILES[profile] }
    // A judge appears as "Guest" everywhere, including any booking they make themselves.
    const bot = new TelegramBot(this.#options.token, journal, SAM, utcOffsetMin, this.#options.now, settings.profile, () => 'Guest')
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const notices = new SandboxNotices(bot, journal, this.#options.simulatedReplyMs, timers)
    const executor = new Executor(journal, calendar, notices, this.#options.now)
    bot.attach(new FrontDesk(calendar, executor, journal, settings))
    const start = token(12)
    const guest = seedDay(calendar, journal, now, start)
    const session: Session = {
      key: token(24),
      code: this.#freeCode(),
      start,
      startLink: `https://t.me/${this.#options.bot}?start=${start}`,
      profile,
      mora: new Mora(calendar, executor, journal, settings),
      bot,
      journal,
      executor,
      guestEvent: guest.id,
      hears: 0,
      timers,
      seenAt: now,
      utcOffsetMin,
      guest,
    }
    this.#byKey.set(session.key, session)
    this.#byStart.set(start, session)
    return session
  }

  // The session's planner for a device key, or null. Every use keeps the session alive.
  mora(key: string): Mora | null {
    const session = this.#byKey.get(key)
    if (!session) return null
    session.seenAt = this.#options.now()
    return session.mora
  }

  mayHear(key: string): boolean {
    const session = this.#byKey.get(key)
    if (!session || session.hears >= HEARS_PER_SANDBOX) return false
    session.hears++
    return true
  }

  keyForCode(code: string): string | null {
    for (const session of this.#byKey.values()) if (session.code === code) return session.key
    return null
  }

  sweep(): void {
    const cutoff = this.#options.now() - IDLE_MS
    for (const session of [...this.#byKey.values()]) if (session.seenAt < cutoff) this.#close(session)
  }

  start(): void {
    if (this.#running) return
    this.#running = true
    this.#stopping = new AbortController()
    void pollUpdates(this.#api, () => this.#running, update => this.handle(update))
  }

  stop(): void {
    this.#running = false
    this.#stopping.abort()
    for (const session of [...this.#byKey.values()]) this.#close(session)
  }

  async handle(update: Update): Promise<void> {
    const message = update.message
    if (message && message.chat.type !== 'private') return
    const chatId = message?.chat.id ?? update.callback_query?.from.id
    if (chatId === undefined) return
    const text = message?.text ?? ''
    if (text.startsWith('/start ')) {
      const session = this.#byStart.get(text.split(' ')[1])
      if (session) return this.#join(session, chatId)
    }
    const session = this.#byChat.get(chatId)
    if (session && this.#byKey.has(session.key)) {
      session.seenAt = this.#options.now()
      return session.bot.handle(update)
    }
    if (update.callback_query) await this.#api('answerCallbackQuery', { callback_query_id: update.callback_query.id, text: 'This demo has ended.' })
    await this.#api('sendMessage', { chat_id: chatId, text: `This demo has ended. Start a new one at ${this.#options.site}/try` })
  }

  // The demo bot answers getMe: shown on the public health check next to the real bot.
  async alive(): Promise<boolean> {
    return (await this.#api('getMe', {}).catch(() => null))?.ok === true
  }

  async #join(session: Session, chatId: number): Promise<void> {
    if (!session.journal.bindClient(session.start, chatId)) {
      await this.#api('sendMessage', {
        chat_id: chatId,
        text: `This demo is already linked to someone else. Start your own at ${this.#options.site}/try`,
      })
      return
    }
    const previous = this.#byChat.get(chatId)
    // One phone, one demo: an earlier sandbox stops messaging this chat.
    if (previous && previous !== session) previous.journal.muteChat(chatId)
    this.#byChat.set(chatId, session)
    session.seenAt = this.#options.now()
    const at = (t: number) => clock(t, session.utcOffsetMin)
    const visit = PROFILES[session.profile].visit
    await this.#api('sendMessage', {
      chat_id: chatId,
      text:
        `You're in ${SAM}'s demo day: your ${visit} with ${SAM} is at ${at(session.guest.start)}–${at(session.guest.end)}, ` +
        `${SAM}'s local time. On ${SAM}'s lens you are "Guest".\n\n` +
        `Go back to the demo page and make ${SAM} run late. The new time comes here, and you decide.`,
    })
    // Made Sam late before joining: the notice that found no chat is sent now instead.
    const opId = session.journal.latestApplied(session.guestEvent)
    const item = opId ? session.journal.operation(opId)?.items.find(i => i.eventId === session.guestEvent) : undefined
    if (opId && item?.notice === 'unreachable') {
      session.journal.setNotice(opId, item.eventId, 'none')
      await session.executor.recover()
    }
  }

  #close(session: Session): void {
    for (const timer of session.timers) clearTimeout(timer)
    session.journal.close()
    this.#byKey.delete(session.key)
    this.#byStart.delete(session.start)
    for (const [chat, owner] of this.#byChat) if (owner === session) this.#byChat.delete(chat)
  }

  #freeCode(): string {
    for (;;) {
      const code = String(randomInt(100_000, 1_000_000))
      if (code !== this.#options.reservedCode && !this.keyForCode(code)) return code
    }
  }
}

// Real clients go through Telegram; the simulated ones are always reachable and confirm shortly after.
class SandboxNotices implements NoticePort {
  readonly #bot: TelegramBot
  readonly #journal: Journal
  readonly #replyMs: number
  readonly #timers: Set<ReturnType<typeof setTimeout>>

  constructor(bot: TelegramBot, journal: Journal, replyMs: number, timers: Set<ReturnType<typeof setTimeout>>) {
    this.#bot = bot
    this.#journal = journal
    this.#replyMs = replyMs
    this.#timers = timers
  }

  async send(item: Item, chatId: number): Promise<'sent' | 'unreachable'> {
    if (chatId > 0) return this.#bot.send(item, chatId)
    const timer = setTimeout(() => {
      this.#timers.delete(timer)
      this.#journal.setReply(item.opId, item.eventId, 'accepted')
    }, this.#replyMs * -chatId)
    this.#timers.add(timer)
    return 'sent'
  }
}

// The UTC offset that puts `now` between 10:00 and 10:15 on Sam's clock.
function samsOffset(now: number): number {
  const utcMin = Math.floor((now % 86_400_000) / MIN)
  return (((SAM_STARTS_AT_MIN + (utcMin % 15) - utcMin) % 1440) + 1440) % 1440
}

// Anna is in the chair and due out in a few minutes; Ben, the judge and Chloe wait back to back;
// Dan comes after a gap, so a 25-minute delay reaches three people and spares him.
function seedDay(calendar: MemoryCalendar, journal: Journal, now: number, guestToken: string): { id: string; start: number; end: number } {
  const base = now - (now % STEP)
  // Ids are salted per sandbox: two days seeded in the same five minutes must never share a plan id.
  const salt = token(4)
  const slot = (label: string, from: number, to: number) => calendar.add(`${label}-${salt}`, base + from * MIN, base + to * MIN, true, label)
  slot('Anna', -40, 10)
  slot('Ben', 10, 40)
  const guest = slot('Guest', 40, 70)
  slot('Chloe', 70, 100)
  slot('Dan', 130, 190)
  journal.enroll(guestToken, guest.id)
  for (const [label, chatId] of Object.entries(SIMULATED)) {
    journal.enroll(`sim-${label}`, `${label}-${salt}`)
    journal.bindClient(`sim-${label}`, chatId)
  }
  return { id: guest.id, start: guest.start, end: guest.end }
}

function token(bytes: number): string {
  return randomBytes(bytes).toString('base64url')
}
