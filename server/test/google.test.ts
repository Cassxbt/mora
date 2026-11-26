import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GoogleCalendar } from '../src/google.ts'

// Google answers DELETE with 204, or 404/410 when the event is already gone. Anything else means
// the event still stands, and must never be reported as removed.
test('remove resolves only when the event is gone', async () => {
  const real = globalThis.fetch
  let status = 204
  globalThis.fetch = (async (url: string) =>
    String(url).includes('oauth2')
      ? new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }))
      : new Response(null, { status })) as typeof fetch
  try {
    const calendar = new GoogleCalendar({ client_id: 'c', client_secret: 's', refreshToken: 'r' }, 60)
    for (status of [204, 404, 410]) await calendar.remove('e1')
    for (status of [403, 500]) await assert.rejects(calendar.remove('e1'), String(status))
  } finally {
    globalThis.fetch = real
  }
})
