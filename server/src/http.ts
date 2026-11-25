import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import type { Mora } from './mora.ts'
import { parseDelay, sounds, type Transcriber } from './voice.ts'

// Guessing a six-digit code at five tries a minute takes months; a burst only costs a minute.
const PAIR_WINDOW_MS = 60_000
const PAIR_ATTEMPTS_PER_WINDOW = 5
const MAX_BODY_BYTES = 16 * 1024
// Twelve seconds of 16 kHz 16-bit mono speech.
const MAX_AUDIO_BYTES = 12 * 16_000 * 2

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Mora-Key',
  'Access-Control-Max-Age': '86400',
}

class BadRequest extends Error {}

export function serve(
  mora: Mora,
  port: number,
  access: { deviceKey: string; pairCode: string },
  voice: Transcriber | null,
  now: () => number = Date.now,
  health: () => Promise<unknown> = async () => ({ ok: true }),
) {
  let pairAttempts: number[] = []
  const server = createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return reply(res, 204)
    const url = new URL(req.url ?? '/', 'http://local')
    try {
      // Public and data-free: whether each provider answers, for the proof page.
      if (req.method === 'GET' && url.pathname === '/health') return reply(res, 200, await health())
      if (req.method === 'POST' && url.pathname === '/pair') {
        pairAttempts = pairAttempts.filter(t => now() - t < PAIR_WINDOW_MS)
        if (pairAttempts.length >= PAIR_ATTEMPTS_PER_WINDOW) return reply(res, 429, { error: 'too many tries, wait a minute' })
        pairAttempts.push(now())
        const { code } = ((await readJson(req)) ?? {}) as { code?: unknown }
        if (!same(String(code ?? ''), access.pairCode)) return reply(res, 401, { error: 'wrong code' })
        return reply(res, 200, { key: access.deviceKey })
      }
      if (!same(String(req.headers['x-mora-key'] ?? ''), access.deviceKey)) return reply(res, 401, { error: 'unknown device' })
      if (req.method === 'GET' && url.pathname === '/preview') {
        const positive = (name: string) => {
          const raw = url.searchParams.get(name)
          if (raw === null) return undefined
          const value = Number(raw)
          if (!Number.isSafeInteger(value) || value <= 0) throw new BadRequest(name)
          return value
        }
        return reply(res, 200, await mora.preview(now(), { freeAt: positive('freeAt'), late: positive('late'), chair: url.searchParams.get('chair') ?? undefined, sure: url.searchParams.get('sure') === '1' }))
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
        const preview = await mora.previewHeard(now(), heard, url.searchParams.get('chair') ?? undefined)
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
