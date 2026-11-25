// The proof page checks the live server and recomputes the evaluation in this browser.
// Every row turns red when its check fails; nothing here is a pasted number.
import { rows, totals } from './proof-data.ts'

type Check = { ok: boolean; ms: number }
type Health = {
  revision: string
  startedAt: number
  checkedAt: number
  calendar: Check
  telegram: Check
  voice: boolean
  recovery: { at: number; ok: boolean } | null
}

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!
const time = (t: number) => new Date(t).toISOString().slice(11, 19) + ' UTC'
const ago = (t: number) => {
  const minutes = Math.round((Date.now() - t) / 60_000)
  return minutes < 1 ? 'just now' : minutes < 120 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`
}

function row(label: string, ok: boolean, detail: string): HTMLLIElement {
  const li = document.createElement('li')
  li.className = ok ? 'pass' : 'fail'
  li.innerHTML = `<span class="mark">${ok ? 'PASS' : 'FAIL'}</span><span class="label">${label}</span><span class="detail">${detail}</span>`
  return li
}

async function live(): Promise<void> {
  const list = $('#live')
  try {
    const res = await fetch('/health', { cache: 'no-store' })
    const h = (await res.json()) as Health
    const recoveryFresh = h.recovery !== null && h.recovery.ok && Date.now() - h.recovery.at < 3 * 60_000
    list.replaceChildren(
      row('Mora server is up', res.ok, `running since ${ago(h.startedAt)} · commit <code>${h.revision.slice(0, 7)}</code>`),
      row('Google Calendar answers', h.calendar.ok, `read the stylist's calendar in ${h.calendar.ms} ms`),
      row('Telegram answers', h.telegram.ok, `bot reachable in ${h.telegram.ms} ms`),
      row('Recovery loop is running', recoveryFresh, h.recovery ? `last pass ${ago(h.recovery.at)}` : 'not run yet'),
      row('Voice transcription configured', h.voice, h.voice ? 'OpenAI whisper-1, speech gated before upload' : 'off: swipes and presets only'),
    )
    $('#live-time').textContent = `Checked ${time(h.checkedAt)}. Cached for 30 s on the server.`
  } catch {
    list.replaceChildren(row('Mora server is up', false, 'no answer from /health'))
  }
}

function recompute(): void {
  const scored = rows()
  const t = totals(scored)
  const pair = (v: number[]) => `<td class="num">${v[0]}</td><td class="num dim">${v[1]}</td>`
  $('#totals').innerHTML = `
    <tr><th>Days matching the labelled answer</th><td class="num">${t.correct}/${t.days}</td><td class="num dim">n/a</td></tr>
    <tr><th>Clients messaged</th>${pair(t.messaged)}</tr>
    <tr><th>Messaged though the delay never reached them</th>${pair(t.needless)}</tr>
    <tr><th>Pushed past closing time</th>${pair(t.pastClosing)}</tr>
    <tr><th>Moved on top of a fixed block</th>${pair(t.clashes)}</tr>`
  $('#days').replaceChildren(...scored.map(r => row(r.c.name, r.mora.correct, r.mora.correct ? 'matches the label' : r.mora.detail)))
  $('#verdict').textContent = t.correct === t.days ? `${t.correct} of ${t.days} recomputed in this browser just now.` : `${t.days - t.correct} days disagree with their label.`
  $('#verdict').className = t.correct === t.days ? 'verdict pass' : 'verdict fail'
}

recompute()
void live()
