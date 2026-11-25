import { scene } from './demo.ts'

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches

// The hero lens types its lines in like a display refresh; reduced motion shows the final frame.
function typeLens(target: HTMLElement, text: string): void {
  if (reduced) return void (target.textContent = text)
  target.textContent = ''
  let shown = 0
  const tick = () => {
    shown = Math.min(text.length, shown + 3)
    target.textContent = text.slice(0, shown)
    if (shown < text.length) setTimeout(tick, 28)
  }
  setTimeout(tick, 500)
}

function renderDemo(lateMin: number): void {
  const s = scene(lateMin)
  $('#late-value').textContent = String(lateMin)
  $('#demo-lens').textContent = s.lens
  $('#demo-day').replaceChildren(
    ...s.day.map(slot => {
      const row = document.createElement('li')
      row.className = slot.inChair ? 'chair' : slot.moved ? 'moved' : 'kept'
      row.innerHTML = `<span class="t">${slot.from}–${slot.to}</span><span class="n">${slot.name}</span><span class="s">${
        slot.inChair ? 'in chair' : slot.moved ? 'moved' : 'untouched'
      }</span>`
      return row
    }),
  )
  const messages = s.messages.map(m => {
    const bubble = document.createElement('li')
    bubble.innerHTML = `<span class="to">To ${m.name}</span><p>${m.text.replace('\n', '<br>')}</p><span class="buttons"><b>That works</b><b>Need another time</b></span>`
    return bubble
  })
  const quiet = s.spared.map(name => {
    const note = document.createElement('li')
    note.className = 'quiet'
    note.textContent = `${name}: the delay never reaches them. No message.`
    return note
  })
  const refusal = s.refused ? [Object.assign(document.createElement('li'), { className: 'refused', textContent: s.refused })] : []
  const onTime = messages.length + quiet.length + refusal.length === 0 ? [Object.assign(document.createElement('li'), { className: 'quiet', textContent: 'On time. Nobody is messaged.' })] : []
  $('#demo-phone').replaceChildren(...refusal, ...messages, ...quiet, ...onTime)
}

typeLens($('#hero-lens'), scene(20).lens)
const slider = $<HTMLInputElement>('#late')
slider.addEventListener('input', () => renderDemo(Number(slider.value)))
renderDemo(Number(slider.value))

for (const el of document.querySelectorAll('[data-reveal]')) el.classList.add('pending')
const observer = new IntersectionObserver(
  entries => entries.filter(e => e.isIntersecting).forEach(e => (e.target.classList.remove('pending'), observer.unobserve(e.target))),
  { rootMargin: '0px 0px -10% 0px' },
)
document.querySelectorAll('[data-reveal]').forEach(el => observer.observe(el))
