// Connects the stylist's Google Calendar once: opens Google's consent page in the system browser
// and saves a refresh token to .keys/google_token.json.
//   npm run connect:google
import { execFile } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { join } from 'node:path'

const KEYS = process.env.MORA_KEYS ?? '.keys'
const PORT = 8790
const REDIRECT = `http://127.0.0.1:${PORT}`
const { client_id, client_secret } = JSON.parse(readFileSync(join(KEYS, 'google_client.json'), 'utf8')).installed

const consent = new URL('https://accounts.google.com/o/oauth2/v2/auth')
consent.search = new URLSearchParams({
  client_id,
  redirect_uri: REDIRECT,
  response_type: 'code',
  scope: 'https://www.googleapis.com/auth/calendar.events',
  access_type: 'offline',
  prompt: 'consent',
}).toString()

const code = await new Promise<string>(resolve => {
  const server = http.createServer((req, res) => {
    const got = new URL(req.url ?? '/', REDIRECT).searchParams.get('code')
    res.end(got ? 'Mora is connected to your calendar. You can close this tab.' : 'No authorisation code.')
    if (!got) return
    server.close()
    server.closeAllConnections()
    resolve(got)
  })
  server.listen(PORT, () => {
    console.log(`Opening Google sign-in. If nothing opens, visit:\n${consent}`)
    execFile('open', [consent.toString()], () => undefined)
  })
})

const res = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  body: new URLSearchParams({ code, client_id, client_secret, redirect_uri: REDIRECT, grant_type: 'authorization_code' }),
})
const token = (await res.json()) as { refresh_token?: string; error?: string }
if (!token.refresh_token) throw new Error(`Google did not return a refresh token: ${token.error ?? res.status}`)
writeFileSync(join(KEYS, 'google_token.json'), JSON.stringify({ refresh_token: token.refresh_token }), { mode: 0o600 })
console.log(`Saved ${join(KEYS, 'google_token.json')}`)
