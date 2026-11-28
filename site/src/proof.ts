// The proof page checks the live server and recomputes the evaluation in this browser.
// A row turns red when its check fails; the evidence images further down are captures, not checks.
import { rows, totals } from './proof-data.ts'
import { checkHtml, daysHtml, totalsHtml } from './render.ts'

type Check = { ok: boolean; ms: number }
type Health = {
  revision: string
  startedAt: number
  checkedAt: number
  calendar: Check
  telegram: Check
  demoBot?: Check | null
  sandboxes?: number | null
  voice: boolean
  recovery: { at: number; ok: boolean } | null
  clients?: { selfBooking: number | null; clientPick: number | null }
}

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!
const time = (t: number) => new Date(t).toISOString().slice(11, 19) + ' UTC'
// Ages are measured on the server's clock, so a visitor's skewed clock cannot fail a check.
const ago = (t: number, now: number) => {
  const minutes = Math.round((now - t) / 60_000)
  return minutes < 1 ? 'just now' : minutes < 120 ? `${minutes} min ago` : minutes < 2880 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`
}

async function live(): Promise<void> {
  const list = $('#live')
  try {
    const res = await fetch('/health', { cache: 'no-store', signal: AbortSignal.timeout(15_000) })
    const h = (await res.json()) as Health
    const recoveryFresh = h.recovery !== null && h.recovery.ok && h.checkedAt - h.recovery.at < 3 * 60_000
    list.innerHTML = [
      checkHtml('Mora server is up', res.ok, `running since ${ago(h.startedAt, h.checkedAt)} · commit <code>${h.revision.slice(0, 7)}</code>`),
      checkHtml('Google Calendar answers', h.calendar.ok, `read the stylist's calendar in ${h.calendar.ms} ms`),
      checkHtml('Telegram bot answers', h.telegram.ok, `the bot's token was accepted (getMe) in ${h.telegram.ms} ms`),
      checkHtml(
        'Judge demo bot answers',
        h.demoBot ? h.demoBot.ok : 'off',
        h.demoBot ? `@MoraDemoBot accepted (getMe) in ${h.demoBot.ms} ms · ${h.sandboxes ?? 0} demo days open now` : 'judge demo days are off on this server',
      ),
      checkHtml('Recovery loop is running', recoveryFresh, h.recovery ? `last pass ${ago(h.recovery.at, h.checkedAt)}` : 'not run yet'),
      checkHtml('Voice key configured', h.voice || 'off', h.voice ? 'an OpenAI key is loaded; this does not test a transcription' : 'voice is optional and off: swipes and presets only'),
      checkHtml('A client booked themselves', h.clients?.selfBooking ? true : 'off', h.clients?.selfBooking ? `last ${ago(h.clients.selfBooking, h.checkedAt)}, on this server` : 'none on this server yet'),
      checkHtml('A client picked a new time', h.clients?.clientPick ? true : 'off', h.clients?.clientPick ? `last ${ago(h.clients.clientPick, h.checkedAt)}, on this server` : 'none on this server yet'),
    ].join('')
    $('#live-time').textContent = `Checked ${time(h.checkedAt)}. Cached for 30 s on the server.`
  } catch {
    list.innerHTML = checkHtml('Mora server is up', false, 'no answer from /health within 15 seconds')
  }
}

// The page arrives pre-rendered from the build; this recomputes it here and replaces it.
function recompute(): void {
  const scored = rows()
  const t = totals(scored)
  $('#totals').innerHTML = totalsHtml(t)
  $('#days').innerHTML = daysHtml(scored)
  $('#verdict').textContent = t.correct === t.days ? `${t.correct} of ${t.days} recomputed in this browser just now.` : `${t.days - t.correct} days disagree with their label.`
  $('#verdict').className = t.correct === t.days ? 'verdict pass' : 'verdict fail'
}

recompute()
void live()
