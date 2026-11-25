// HTML for the demo and the evaluation. The build uses these to pre-render the pages, so a
// reader without JavaScript (or an LLM fetching the page) sees the real content; the browser
// uses the same functions to re-render live.
import type { Row, totals } from '../../eval/score.ts'
import type { Scene } from './demo.ts'

export function dayHtml(s: Scene): string {
  return s.day
    .map(slot => {
      const state = slot.inChair ? 'chair' : slot.moved ? 'moved' : 'kept'
      const label = slot.inChair ? 'in chair' : slot.moved ? 'moved' : 'untouched'
      return `<li class="${state}"><span class="t">${slot.from}–${slot.to}</span><span class="n">${slot.name}</span><span class="s">${label}</span></li>`
    })
    .join('')
}

export function phoneHtml(s: Scene): string {
  if (s.refused) return `<li class="refused">${s.refused}</li>`
  if (s.messages.length === 0) return `<li class="quiet">On time. Nobody is messaged.</li>`
  const messages = s.messages.map(
    m =>
      `<li data-client="${m.name}"><span class="to">To ${m.name}</span><p>${m.text.replace('\n', '<br>')}</p><span class="buttons"><button type="button" data-accept>That works</button><button type="button" data-decline>Need another time</button></span></li>`,
  )
  const quiet = s.spared.map(name => `<li class="quiet">${name}: the delay never reaches them. No message.</li>`)
  return [...messages, ...quiet].join('')
}

export function totalsHtml(t: ReturnType<typeof totals>): string {
  const pair = (v: number[]) => `<td class="num">${v[0]}</td><td class="num dim">${v[1]}</td>`
  return [
    `<tr><th>Days matching the labelled answer</th><td class="num">${t.correct}/${t.days}</td><td class="num dim">n/a</td></tr>`,
    `<tr><th>Clients messaged</th>${pair(t.messaged)}</tr>`,
    `<tr><th>Messaged though the delay never reached them</th>${pair(t.needless)}</tr>`,
    `<tr><th>Pushed past closing time</th>${pair(t.pastClosing)}</tr>`,
    `<tr><th>Moved on top of a fixed block</th>${pair(t.clashes)}</tr>`,
  ].join('')
}

export function checkHtml(label: string, ok: boolean | 'off', detail: string): string {
  const state = ok === 'off' ? 'off' : ok ? 'pass' : 'fail'
  const mark = ok === 'off' ? 'OFF' : ok ? 'PASS' : 'FAIL'
  return `<li class="${state}"><span class="mark">${mark}</span><span class="label">${label}</span><span class="detail">${detail}</span></li>`
}

export const daysHtml = (scored: Row[]) =>
  scored.map(r => checkHtml(r.c.name, r.mora.correct, r.mora.correct ? 'matches the label' : r.mora.detail)).join('')
