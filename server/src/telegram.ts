import type { NoticePort } from './executor.ts'
import type { FrontDesk } from './desk.ts'
import type { Item, Journal, Offer } from './journal.ts'
import { bookedText, clock, noticeText } from './lens.ts'
import { fetchConnected } from './net.ts'
import { DAY_MS, localMidnight } from './time.ts'
import { PROFILES, type Profile } from './profile.ts'

const TIMEOUT_MS = 40_000
const POLL_BACKOFF_MS = 3_000
// Telegram asks a bot that sends too fast to wait; longer than this is an outage, not a pause.
const MAX_RETRY_AFTER_S = 10

type Sender = { id: number; first_name?: string }
type CallbackQuery = { id: string; from: Sender; data?: string; message?: { chat: { id: number }; message_id: number } }
export type Update = { update_id: number; message?: { chat: { id: number; type: string }; from?: Sender; text?: string }; callback_query?: CallbackQuery }
type Button = { text: string; callback_data: string }
type ApiResult = { ok: boolean; result?: unknown; error_code?: number; description?: string; parameters?: { retry_after?: number } }
export type TelegramCall = (method: string, params: Record<string, unknown>) => Promise<ApiResult>

// A Bot API client. A 429 is retried once after the wait Telegram names, so a room full of people
// answering at the same moment still gets through. `signal` cancels anything in flight on shutdown.
export function telegramApi(token: string, signal: () => AbortSignal): TelegramCall {
  const call: TelegramCall = async (method, params) => {
    const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params) }
    const res = await fetchConnected(
      `https://api.telegram.org/bot${token}/${method}`,
      { ...init, signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), signal()]) },
      signal(),
    )
    return (await res.json()) as ApiResult
  }
  return async (method, params) => {
    const first = await call(method, params)
    const wait = first.error_code === 429 ? (first.parameters?.retry_after ?? 1) : null
    if (wait === null || wait > MAX_RETRY_AFTER_S) return first
    await new Promise(r => setTimeout(r, wait * 1000))
    return call(method, params)
  }
}

// Long-polls one bot's updates until `running()` turns false, handing each over in order.
export async function pollUpdates(call: TelegramCall, running: () => boolean, handle: (update: Update) => Promise<void>): Promise<void> {
  let offset = 0
  let lastError = ''
  while (running()) {
    try {
      const res = await call('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] })
      // A refusal (another poller, a revoked token) must not turn into a tight retry loop.
      if (!res.ok) throw new Error(`getUpdates ${res.error_code}: ${res.description}`)
      lastError = ''
      for (const update of (res.result ?? []) as Update[]) {
        offset = update.update_id + 1
        await handle(update).catch(error => console.error('telegram update failed', error))
      }
    } catch (error) {
      // Polling drops on flaky links are routine; the next poll resumes from the same offset.
      // A new kind of failure, such as a revoked token, is logged once rather than every 3 seconds.
      const message = error instanceof Error ? error.message : String(error)
      if (message !== lastError) console.warn('telegram polling:', message)
      lastError = message
      if (running()) await new Promise(r => setTimeout(r, POLL_BACKOFF_MS))
    }
  }
}

// A client's answer is bound to the exact change it was sent for: r:<operation>:<position>:<a|d>.
// The booking's position in that change keeps the button inside Telegram's 64-byte limit
// whatever the calendar's event ids look like.
const REPLY = /^r:([0-9a-f]{12}(?:-\d+)?):(\d{1,2}):([ad])$/
// A pick from an offer of free times: p:<offer>:<slot index>, or p:<offer>:x for "none of these".
// b:<offer>:<slot index> is the same for a brand-new booking.
const PICK = /^p:([0-9a-f]{8}):(\d|x)$/
const BOOK = /^b:([0-9a-f]{8}):(\d|x)$/

export class TelegramBot implements NoticePort {
  readonly #api: TelegramCall
  readonly #journal: Journal
  readonly #stylist: string
  readonly #profile: Profile
  readonly #clientName: (firstName?: string) => string
  readonly #offsetMin: number
  readonly #now: () => number
  #desk: FrontDesk | null = null
  #running = false
  #stopping = new AbortController()

  constructor(
    token: string,
    journal: Journal,
    stylist: string,
    offsetMin: number,
    now: () => number = Date.now,
    profile: Profile = PROFILES.studio,
    clientName: (firstName?: string) => string = calendarName,
  ) {
    this.#profile = profile
    this.#clientName = clientName
    this.#api = telegramApi(token, () => this.#stopping.signal)
    this.#journal = journal
    this.#stylist = stylist
    this.#offsetMin = offsetMin
    this.#now = now
  }

  async send(item: Item, chatId: number): Promise<'sent' | 'unreachable'> {
    const position = this.#journal.operation(item.opId)!.items.findIndex(i => i.eventId === item.eventId)
    const text = noticeText(this.#stylist, item.fromStart, { start: item.toStart, end: item.toEnd }, this.#offsetMin, this.#profile)
    const res = await this.#api('sendMessage', {
      chat_id: chatId,
      text,
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'That works', callback_data: `r:${item.opId}:${position}:a` },
            { text: 'Need another time', callback_data: `r:${item.opId}:${position}:d` },
          ],
        ],
      },
    })
    if (res.ok) return 'sent'
    if (res.error_code === 403 || res.error_code === 400) return 'unreachable'
    throw new Error(`Telegram ${res.error_code}: ${res.description}`)
  }

  start(desk: FrontDesk): void {
    if (this.#running) return
    this.attach(desk)
    this.#running = true
    this.#stopping = new AbortController()
    void pollUpdates(this.#api, () => this.#running, update => this.handle(update))
  }

  // For a bot whose updates arrive through someone else's poller, e.g. a judge sandbox.
  attach(desk: FrontDesk): void {
    this.#desk = desk
  }

  // The bot token still works and Telegram answers: used by the public health check.
  async alive(): Promise<boolean> {
    return (await this.#api('getMe', {}).catch(() => null))?.ok === true
  }

  // Cancels the open long poll too, so shutdown never waits on Telegram.
  stop(): void {
    this.#running = false
    this.#stopping.abort()
  }

  async handle(update: Update): Promise<void> {
    const text = update.message?.text
    const message = update.message
    if (message?.chat.type === 'private' && text?.startsWith('/start')) return this.#onStart(message.chat.id, text, message.from?.first_name)
    const command = message?.chat.type === 'private' ? text?.match(/^\/(book|stop)(?:@\w+)?$/)?.[1] : undefined
    if (command === 'book') return this.#offerBooking(message!.chat.id)
    if (command === 'stop') {
      this.#journal.muteChat(message!.chat.id)
      await this.#api('sendMessage', {
        chat_id: message!.chat.id,
        text: `Done. Mora won't message you any more. Your bookings with ${this.#stylist} are unchanged; if one has to move, you won't hear it here. Press Start to turn messages back on.`,
      })
      return
    }
    const query = update.callback_query
    if (!query?.data) return
    if (query.data === 'noop') return void (await this.#api('answerCallbackQuery', { callback_query_id: query.id }))
    if (query.data === 'book') {
      await this.#api('answerCallbackQuery', { callback_query_id: query.id })
      return this.#offerBooking(query.from.id)
    }
    const book = query.data.match(BOOK)
    if (book) return this.#onBook(query, book[1], book[2])
    const reply = query.data.match(REPLY)
    if (reply) return this.#onReply(query, reply[1], Number(reply[2]), reply[3] === 'a')
    const pick = query.data.match(PICK)
    if (pick) return this.#onPick(query, pick[1], pick[2])
  }

  async #onStart(chatId: number, text: string, firstName?: string): Promise<void> {
    const token = text.split(' ')[1] ?? ''
    // Starting the bot again, from a plain Start or the salon's QR code, turns messages back on.
    const resumed = (!token || token === 'book') && this.#journal.unmuteChat(chatId)
    if (token === 'book') return this.#offerBooking(chatId)
    const eventId = token ? this.#journal.bindClient(token, chatId) : null
    if (eventId) {
      await this.#api('sendMessage', {
        chat_id: chatId,
        text: `You're linked to your booking with ${this.#stylist}. If ${this.#stylist} runs late, the new time comes here and you can confirm it in one tap.`,
      })
      return
    }
    if (resumed) {
      await this.#api('sendMessage', { chat_id: chatId, text: `Messages are back on. If ${this.#stylist} runs late, the new time comes here.` })
      return
    }
    await this.#api('sendMessage', {
      chat_id: chatId,
      text: token ? `This link has expired. You can book a new time below.` : `Hi${firstName ? ` ${firstName}` : ''}. Book a time with ${this.#stylist}:`,
      reply_markup: { inline_keyboard: [[{ text: 'Book a time', callback_data: 'book' }]] },
    })
  }

  async #offerBooking(chatId: number): Promise<void> {
    const result = await this.#desk!.openBooking(chatId, this.#now()).catch(() => null)
    if (result?.kind === 'offer') {
      await this.#api('sendMessage', {
        chat_id: chatId,
        text: `Book with ${this.#stylist}. Pick a time:`,
        reply_markup: { inline_keyboard: this.#offerButtons(result.offer, 'b') },
      })
      return
    }
    const text =
      result?.kind === 'already'
        ? `You're already booked with ${this.#stylist} for ${this.#when(result.start)}.`
        : result?.kind === 'full'
          ? `${this.#stylist} has no free times today or tomorrow.`
          : result?.kind === 'slow_down'
            ? `Please wait a minute before asking again.`
            : `Booking is unavailable right now. Please try again shortly.`
    await this.#api('sendMessage', { chat_id: chatId, text })
  }

  async #onBook(query: CallbackQuery, offerId: string, choice: string): Promise<void> {
    const answer = (text: string) => this.#api('answerCallbackQuery', { callback_query_id: query.id, text })
    if (choice === 'x' || !this.#desk) {
      await answer('No problem.')
      return this.#setButtons(query, [[{ text: 'Book a time', callback_data: 'book' }]])
    }
    const result = await this.#desk.book(offerId, Number(choice), query.from.id, this.#clientName(query.from.first_name), this.#now()).catch(() => null)
    if (result?.kind === 'booked') {
      await answer('Booked.')
      if (!query.message) return
      await this.#api('editMessageText', {
        chat_id: query.message.chat.id,
        message_id: query.message.message_id,
        text: `Booked with ${this.#stylist}: ${this.#when(result.slot.start)}–${clock(result.slot.end, this.#offsetMin)}. If ${this.#stylist} runs late, the new time comes here.`,
        reply_markup: { inline_keyboard: [] },
      })
      return
    }
    if (result?.kind === 'offer') {
      await answer('That time just went. Here are the next ones.')
      return this.#setButtons(query, this.#offerButtons(result.offer, 'b'))
    }
    if (result?.kind === 'spent') return void (await answer('Already done.'))
    if (result?.kind === 'unsettled') {
      await answer('That time was just taken.')
      return this.#setButtons(query, [[{ text: 'Try /book again in a minute', callback_data: 'noop' }]])
    }
    const why =
      result?.kind === 'already' ? 'You already have a booking.' : result?.kind === 'full' ? 'No free times right now.' : "That didn't go through. Try /book again."
    await answer(why)
    await this.#setButtons(query, [])
  }

  async #onReply(query: CallbackQuery, opId: string, position: number, accepted: boolean): Promise<void> {
    const eventId = this.#journal.operation(opId)?.items[position]?.eventId
    if (!eventId || this.#journal.chatFor(eventId) !== query.from.id) {
      return void (await this.#api('answerCallbackQuery', { callback_query_id: query.id, text: 'This booking belongs to someone else.' }))
    }
    if (!this.#journal.setReply(opId, eventId, accepted ? 'accepted' : 'declined')) {
      return void (await this.#api('answerCallbackQuery', { callback_query_id: query.id, text: 'This time was replaced by a newer one.' }))
    }
    if (accepted) {
      await this.#api('answerCallbackQuery', { callback_query_id: query.id, text: 'Thanks, sent.' })
      return this.#setButtons(query, [[{ text: 'Confirmed', callback_data: 'noop' }]])
    }
    // If free times cannot be read, the client is asked to get in touch and the lens shows it.
    const offer = await this.#desk?.offer(opId, eventId, query.from.id, this.#now()).catch(() => null)
    await this.#api('answerCallbackQuery', { callback_query_id: query.id, text: offer ? 'Pick a time that works.' : 'Sent.' })
    if (offer) return this.#setButtons(query, this.#offerButtons(offer))
    this.#journal.setReply(opId, eventId, 'call')
    await this.#setButtons(query, [[{ text: `No free times. Please contact ${this.#stylist}`, callback_data: 'noop' }]])
  }

  async #onPick(query: CallbackQuery, offerId: string, choice: string): Promise<void> {
    if (!this.#desk) return
    const answer = (text: string) => this.#api('answerCallbackQuery', { callback_query_id: query.id, text })
    const contact = [[{ text: `Please contact ${this.#stylist} for another time`, callback_data: 'noop' }]]
    if (choice === 'x') {
      if (!this.#desk.decline(offerId, query.from.id)) return void (await answer('Already done.'))
      await answer(`Noted. ${this.#stylist} can see this.`)
      return this.#setButtons(query, contact)
    }
    const result = await this.#desk.pick(offerId, Number(choice), query.from.id, this.#now())
    switch (result.kind) {
      case 'moved': {
        await answer('Booked.')
        if (!query.message) return
        // The message itself now states the agreed time, so nothing stale is left on screen.
        await this.#api('editMessageText', {
          chat_id: query.message.chat.id,
          message_id: query.message.message_id,
          text: bookedText(this.#stylist, this.#when(result.slot.start), result.slot.end, this.#offsetMin, this.#profile),
          reply_markup: { inline_keyboard: [] },
        })
        return
      }
      case 'retry':
        await answer('That time just went. Here are the next ones.')
        return this.#setButtons(query, this.#offerButtons(result.offer))
      case 'superseded':
        await answer(`${this.#stylist} sent you a newer time.`)
        return this.#setButtons(query, [[{ text: 'Replaced by a newer time', callback_data: 'noop' }]])
      case 'spent':
        return void (await answer('Already done.'))
      case 'call':
        await answer(`Noted. ${this.#stylist} can see this.`)
        return this.#setButtons(query, contact)
    }
  }

  #offerButtons(offer: Offer, prefix: 'p' | 'b' = 'p'): Button[][] {
    return [
      ...offer.slots.map((slot, i) => [{ text: this.#when(slot.start), callback_data: `${prefix}:${offer.id}:${i}` }]),
      [{ text: 'None of these work', callback_data: `${prefix}:${offer.id}:x` }],
    ]
  }

  // "Today 16:10" or "Tomorrow 09:00", in the salon's time.
  #when(t: number): string {
    const today = localMidnight(this.#now(), this.#offsetMin)
    return `${t >= today + DAY_MS ? 'Tomorrow' : 'Today'} ${clock(t, this.#offsetMin)}`
  }

  async #setButtons(query: CallbackQuery, rows: Button[][]): Promise<void> {
    if (!query.message) return
    await this.#api('editMessageReplyMarkup', {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      reply_markup: { inline_keyboard: rows },
    })
  }
}

// The stylist's calendar shows the client's own name as they wrote it; only the lens is ASCII.
function calendarName(firstName = ''): string {
  return firstName.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 40) || 'Client'
}
