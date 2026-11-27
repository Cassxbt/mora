import { randomBytes, randomInt } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { profileNamed } from './profile.ts'

const env = (name: string, fallback: string) => process.env[name] ?? fallback
const keys = env('MORA_KEYS', '.keys')
const readKey = (file: string) => readFileSync(join(keys, file), 'utf8').trim()

export const config = {
  port: Number(env('MORA_PORT', '8787')),
  db: env('MORA_DB', 'mora.db'),
  stylist: env('MORA_STYLIST', 'Sam'),
  // The words on the lens and in messages: studio (salons, trainers), interview (recruiters), calls.
  profile: profileNamed(env('MORA_PROFILE', 'studio')),
  // One salon, one fixed UTC offset in minutes (choose a zone without daylight saving, or update it when the clocks change).
  utcOffsetMin: Number(env('MORA_UTC_OFFSET_MIN', '60')),
  opening: env('MORA_OPENING', '09:00'),
  closing: env('MORA_CLOSING', '19:00'),
  bufferMin: Number(env('MORA_BUFFER_MIN', '0')),
  // Length of a booking a client makes themselves.
  serviceMin: Number(env('MORA_SERVICE_MIN', '45')),
  // The glasses app trades the pairing code, shown at startup, for this key. The code stays valid
  // until the server restarts with a new one, so a judge sandbox can share it; one key serves every
  // paired device, and deleting .keys/device_key and restarting unpairs them all.
  deviceKey: () => {
    const path = join(keys, 'device_key')
    if (!existsSync(path)) writeFileSync(path, randomBytes(24).toString('base64url'), { mode: 0o600 })
    return readKey('device_key')
  },
  pairCode: env('MORA_PAIR_CODE', String(randomInt(100_000, 1_000_000))),
  google: () => ({
    client: JSON.parse(readKey('google_client.json')).installed as { client_id: string; client_secret: string },
    refreshToken: JSON.parse(readKey('google_token.json')).refresh_token as string,
  }),
  telegramToken: () => readKey('telegram_token'),
  // A second bot for judge sandboxes, so a judge's chat is never also a real client's chat.
  demoToken: () => (existsSync(join(keys, 'telegram_token_demo')) ? readKey('telegram_token_demo') : null),
  demoBot: env('MORA_DEMO_BOT', 'MoraDemoBot'),
  // Where the judge site lives: expired demo links point back to it.
  site: env('MORA_SITE', 'http://localhost:8787'),
  openaiKey: () => readKey('openai_key'),
}
