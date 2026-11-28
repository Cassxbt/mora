import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import type { Mora } from './mora.ts'
import { PROFILES, type ProfileName } from './profile.ts'
import type { SandboxSession } from './sandbox.ts'
import { parseDelay, sounds, type Transcriber } from './voice.ts'

// Guessing a six-digit code at five tries a minute takes months; a burst only costs a minute.
const PAIR_WINDOW_MS = 60_000
const PAIR_ATTEMPTS_PER_WINDOW = 5
const MAX_BODY_BYTES = 16 * 1024
// Twelve seconds of 16 kHz 16-bit mono speech.
const MAX_AUDIO_BYTES = 12 * 16_000 * 2
// A delay beyond half a day, or a free-at time beyond three days either way, is a typo or a probe.
const MAX_LATE_MIN = 12 * 60
const FREE_AT_RANGE_MS = 3 * 86_400_000
// Twenty demo days per address per ten minutes: a panel of judges behind one venue's network
// still gets a day each, and a script still cannot fill every seat.
const SANDBOX_WINDOW_MS = 10 * 60_000
const SANDBOX_OPENS_PER_WINDOW = 20

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Mora-Key',
  'Access-Control-Max-Age': '86400',
}

class BadRequest extends Error {}

// Who a device is: a pairing code buys a key, and a key names the Mora it may drive.
export type Devices = {
  pair(code: string): string | null
  mora(key: string): Mora | null
}

// Judge sandboxes: a private demo day per visitor.
export type Demo = {
  open(profile: ProfileName): Pick<SandboxSession, 'key' | 'code' | 'startLink' | 'profile'> | null
  mora(key: string): Mora | null
  keyForCode(code: string): string | null
  // Counts one transcription against the sandbox; false once its allowance is spent.
  mayHear(key: string): boolean
}

// The real salon: one pairing code and one key, both compared in constant time.
export function salon(mora: Mora, access: { deviceKey: string; pairCode: string }): Devices {
  return {
    pair: code => (same(code, access.pairCode) ? access.deviceKey : null),
    mora: key => (same(key, access.deviceKey) ? mora : null),
  }
}

export function serve(
  devices: Devices,
  port: number,
  voice: Transcriber | null,
  now: () => number = Date.now,
  health: () => Promise<unknown> = async () => ({ ok: true }),
  demo: Demo | null = null,
) {
  const pairAttempts = new Map<string, number[]>()
  const opens = new Map<string, number[]>()
  // Recent events per visitor inside a window; the map is pruned as it is read.
  const recent = (log: Map<string, number[]>, visitor: string, windowMs: number) => {
    for (const [key, times] of log) if (times.every(t => now() - t >= windowMs)) log.delete(key)
    return (log.get(visitor) ?? []).filter(t => now() - t < windowMs)
  }
  const server = createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return reply(res, 204)
    const url = new URL(req.url ?? '/', 'http://local')
    try {
      // Public and data-free: whether each provider answers, for the proof page.
      if (req.method === 'GET' && url.pathname === '/health') return reply(res, 200, await health())
      if (req.method === 'POST' && url.pathname === '/pair') {
        const visitor = clientAddress(req)
        const tries = recent(pairAttempts, visitor, PAIR_WINDOW_MS)
        if (tries.length >= PAIR_ATTEMPTS_PER_WINDOW) return reply(res, 429, { error: 'too many tries, wait a minute' })
        pairAttempts.set(visitor, [...tries, now()])
        const { code } = ((await readJson(req)) ?? {}) as { code?: unknown }
        const key = devices.pair(String(code ?? '')) ?? demo?.keyForCode(String(code ?? '')) ?? null
        if (!key) return reply(res, 401, { error: 'wrong code' })
        return reply(res, 200, { key })
      }
      if (req.method === 'POST' && url.pathname === '/sandbox') {
        if (!demo) return reply(res, 503, { error: 'demo unavailable' })
        const { profile } = ((await readJson(req)) ?? {}) as { profile?: unknown }
        if (typeof profile !== 'string' || !Object.hasOwn(PROFILES, profile)) throw new BadRequest('profile')
        const visitor = clientAddress(req)
        const opened = recent(opens, visitor, SANDBOX_WINDOW_MS)
        if (opened.length >= SANDBOX_OPENS_PER_WINDOW) return reply(res, 429, { error: 'too many demos, wait a few minutes' })
        const session = demo.open(profile as ProfileName)
        if (!session) return reply(res, 503, { error: 'every demo seat is taken, try again in a few minutes' })
        opens.set(visitor, [...opened, now()])
        const { key, code, startLink } = session
        return reply(res, 200, { key, code, startLink, profile: session.profile })
      }
      const deviceKey = String(req.headers['x-mora-key'] ?? '')
      const salonMora = devices.mora(deviceKey)
      const mora = salonMora ?? demo?.mora(deviceKey) ?? null
      if (!mora) return reply(res, 401, { error: 'unknown device' })
      if (req.method === 'GET' && url.pathname === '/preview') {
        const positive = (name: string) => {
          const raw = url.searchParams.get(name)
          if (raw === null) return undefined
          const value = Number(raw)
          if (!Number.isSafeInteger(value) || value <= 0) throw new BadRequest(name)
          return value
        }
        const late = positive('late')
        const freeAt = positive('freeAt')
        if (late !== undefined && late > MAX_LATE_MIN) throw new BadRequest('late')
        if (freeAt !== undefined && Math.abs(freeAt - now()) > FREE_AT_RANGE_MS) throw new BadRequest('freeAt')
        return reply(res, 200, await mora.preview(now(), { freeAt, late, chair: url.searchParams.get('chair') ?? undefined, sure: url.searchParams.get('sure') === '1' }))
      }
      if (req.method === 'POST' && url.pathname === '/commit') {
        const body = (await readJson(req)) as { planId?: unknown; freeAt?: unknown; chair?: unknown; sure?: unknown } | null
        if (typeof body !== 'object' || body === null) throw new BadRequest('body')
        if (typeof body.planId !== 'string' || !/^[0-9a-f]{12}$/.test(body.planId)) throw new BadRequest('planId')
        if (!Number.isSafeInteger(body.freeAt) || (body.freeAt as number) <= 0) throw new BadRequest('freeAt')
        if (body.chair !== null && typeof body.chair !== 'string') throw new BadRequest('chair')
        return reply(res, 200, await mora.commit(now(), body.planId, body.freeAt as number, body.chair, body.sure === true))
      }
      if (req.method === 'POST' && url.pathname === '/hear') {
        if (!voice) return reply(res, 503, { error: 'voice unavailable' })
        if (!salonMora && !demo?.mayHear(deviceKey)) return reply(res, 429, { error: 'voice limit reached for this demo' })
        const audio = await readBody(req, MAX_AUDIO_BYTES)
        if (!sounds(audio)) return reply(res, 200, { heard: null })
        let said: string
        try {
          said = await voice.transcribe(audio)
        } catch (error) {
          console.error('transcription failed', error)
          return reply(res, 503, { error: 'voice unavailable' })
        }
        const heard = parseDelay(said)
        if (!heard) return reply(res, 200, { heard: null })
        const preview = await mora.previewHeard(now(), heard, url.searchParams.get('chair') ?? undefined, url.searchParams.get('sure') === '1')
        if (!preview) return reply(res, 200, { heard, note: `${'freeAt' in heard ? heard.freeAt : ''} has already passed.` })
        return reply(res, 200, { heard, preview })
      }
      if (req.method === 'GET' && url.pathname === '/status') return reply(res, 200, mora.status(now()))
      reply(res, 404, { error: 'not found' })
    } catch (error) {
      if (error instanceof BadRequest) return reply(res, error.message === 'too large' ? 413 : 400, { error: `bad ${error.message}` })
      console.error(error)
      // A failed commit may have moved something; only a failed read can promise nothing changed.
      reply(res, 502, { error: url.pathname === '/commit' ? 'calendar unavailable mid-change' : 'calendar unavailable' })
    }
  })
  server.listen(port)
  return server
}

// Behind Caddy every request comes from loopback. The last forwarded address is the one Caddy
// itself appended; earlier entries are whatever the client claimed.
function clientAddress(req: IncomingMessage): string {
  const direct = req.socket.remoteAddress ?? ''
  const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim()
  return /^(::1|127\.|::ffff:127\.)/.test(direct) && forwarded ? forwarded : direct
}

function same(given: string, expected: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

function reply(res: ServerResponse, status: number, body?: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...CORS })
  res.end(body === undefined ? '' : JSON.stringify(body))
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > limit) throw new BadRequest('too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const raw = (await readBody(req, MAX_BODY_BYTES)).toString('utf8')
  try {
    return JSON.parse(raw || '{}')
  } catch {
    throw new BadRequest('json')
  }
}
