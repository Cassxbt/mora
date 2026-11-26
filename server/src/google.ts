import type { CalendarEvent, CalendarPort, MoveResult } from './executor.ts'
import { fetchConnected } from './net.ts'
import type { Slot } from './planner.ts'

const API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
const TIMEOUT_MS = 10_000

type GoogleEvent = {
  id: string
  etag: string
  status?: string
  summary?: string
  transparency?: string
  start: { dateTime?: string; date?: string }
  end: { dateTime?: string; date?: string }
  extendedProperties?: { private?: Record<string, string> }
}

export class GoogleCalendar implements CalendarPort {
  readonly #credentials: { client_id: string; client_secret: string; refreshToken: string }
  readonly #utcOffsetMin: number
  #token: { value: string; expiresAt: number } | null = null

  constructor(credentials: { client_id: string; client_secret: string; refreshToken: string }, utcOffsetMin: number) {
    this.#credentials = credentials
    this.#utcOffsetMin = utcOffsetMin
  }

  async get(eventId: string): Promise<CalendarEvent | null> {
    const res = await this.#call('GET', `${API}/${encodeURIComponent(eventId)}`)
    if (res.status === 404 || res.status === 410) return null
    const event = (await this.#json(res)) as GoogleEvent
    return toEvent(event, this.#utcOffsetMin)
  }

  async list(from: number, to: number): Promise<CalendarEvent[]> {
    const events: CalendarEvent[] = []
    let pageToken: string | undefined
    do {
      const query = new URLSearchParams({
        timeMin: new Date(from).toISOString(),
        timeMax: new Date(to).toISOString(),
        singleEvents: 'true',
        orderBy: 'startTime',
        maxResults: '250',
        ...(pageToken && { pageToken }),
      })
      const page = (await this.#json(await this.#call('GET', `${API}?${query}`))) as { items: GoogleEvent[]; nextPageToken?: string }
      events.push(...page.items.map(e => toEvent(e, this.#utcOffsetMin)).filter((e): e is CalendarEvent => e !== null))
      pageToken = page.nextPageToken
    } while (pageToken)
    return events
  }

  // Conditional and silent: Google applies it only if nobody changed the booking since we read it,
  // and sends no email, because Mora tells clients itself once the whole plan holds.
  async move(eventId: string, to: Slot, etag: string): Promise<MoveResult> {
    const res = await this.#call('PATCH', `${API}/${encodeURIComponent(eventId)}?sendUpdates=none`, {
      body: { start: { dateTime: new Date(to.start).toISOString() }, end: { dateTime: new Date(to.end).toISOString() } },
      ifMatch: etag,
    })
    if (res.status >= 500) throw new Error(`Calendar ${res.status}: outcome unknown`)
    if (!res.ok) return { ok: false, status: res.status }
    return { ok: true, etag: ((await res.json()) as GoogleEvent).etag }
  }

  async create(label: string, slot: Slot, booking?: string): Promise<CalendarEvent> {
    const res = await this.#call('POST', `${API}?sendUpdates=none`, {
      body: {
        summary: label,
        start: { dateTime: new Date(slot.start).toISOString() },
        end: { dateTime: new Date(slot.end).toISOString() },
        extendedProperties: { private: { mora: '1', label, ...(booking ? { booking } : {}) } },
      },
    })
    return toEvent((await this.#json(res)) as GoogleEvent, this.#utcOffsetMin)!
  }

  // Resolves only when the event is gone: deleted now, or already deleted (404, 410).
  async remove(eventId: string): Promise<void> {
    const res = await this.#call('DELETE', `${API}/${encodeURIComponent(eventId)}?sendUpdates=none`)
    if (res.ok || res.status === 404 || res.status === 410) return
    throw Object.assign(new Error(`Calendar ${res.status}: event not removed`), { definite: res.status < 500 })
  }

  async #call(method: string, url: string, options: { body?: unknown; ifMatch?: string } = {}): Promise<Response> {
    const headers: Record<string, string> = { Authorization: `Bearer ${await this.#accessToken()}` }
    if (options.body) headers['Content-Type'] = 'application/json'
    if (options.ifMatch) headers['If-Match'] = options.ifMatch
    return fetchConnected(url, {
      method,
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  }

  async #json(res: Response): Promise<unknown> {
    // `definite`: Google answered and refused, so nothing was created or changed.
    if (!res.ok) throw Object.assign(new Error(`Calendar ${res.status}: ${await res.text()}`), { definite: res.status < 500 })
    return res.json()
  }

  async #accessToken(): Promise<string> {
    if (this.#token && this.#token.expiresAt > Date.now() + 60_000) return this.#token.value
    const res = await fetchConnected('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: this.#credentials.client_id,
        client_secret: this.#credentials.client_secret,
        refresh_token: this.#credentials.refreshToken,
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const body = (await res.json()) as { access_token?: string; expires_in?: number; error?: string }
    if (!body.access_token) throw new Error(`Google token refresh failed: ${body.error}`)
    this.#token = { value: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 }
    return this.#token.value
  }
}

// Entries marked "free" never block a client. An all-day entry marked busy ("Day off") blocks
// the whole salon day; Google creates all-day entries as free unless the stylist says otherwise.
function toEvent(event: GoogleEvent, utcOffsetMin: number): CalendarEvent | null {
  if (event.status === 'cancelled' || event.transparency === 'transparent') return null
  const start = event.start.dateTime ? Date.parse(event.start.dateTime) : event.start.date ? localDate(event.start.date, utcOffsetMin) : NaN
  const end = event.end.dateTime ? Date.parse(event.end.dateTime) : event.end.date ? localDate(event.end.date, utcOffsetMin) : NaN
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  const own = event.extendedProperties?.private
  return {
    id: event.id,
    etag: event.etag,
    start,
    end,
    movable: own?.mora === '1',
    label: own?.label ?? event.summary ?? 'Busy',
    booking: own?.booking,
  }
}

// "2026-11-27" as local midnight in the salon's timezone.
function localDate(date: string, utcOffsetMin: number): number {
  return Date.parse(`${date}T00:00:00Z`) - utcOffsetMin * 60_000
}
