import { choices, picked, scene, when } from './demo.ts'
import { dayHtml, phoneHtml } from './render.ts'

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
  $('#demo-day').innerHTML = dayHtml(s)
  $('#demo-phone').innerHTML = phoneHtml(s)
}

// The client's side of the demo: confirm, or ask for another time and pick one. The pick runs
// through the planner's free-slot search, and the lens shows what the stylist would now read.
$('#demo-phone').addEventListener('click', event => {
  const button = (event.target as HTMLElement).closest('button')
  const bubble = button?.closest<HTMLElement>('[data-client]')
  if (!button || !bubble) return
  const name = bubble.dataset.client!
  const lateMin = Number(slider.value)
  if (button.hasAttribute('data-accept')) {
    bubble.querySelector('.buttons')!.outerHTML = '<span class="done">Confirmed</span>'
    return
  }
  if (button.hasAttribute('data-decline')) {
    const options = choices(lateMin, name)
    bubble.querySelector('.buttons')!.outerHTML =
      `<span class="buttons slots">${options.map((slot, i) => `<button type="button" data-slot="${i}">${when(slot.start)}</button>`).join('')}</span>`
    return
  }
  const slot = choices(lateMin, name)[Number(button.dataset.slot)]
  if (!slot) return
  const outcome = picked(lateMin, name, slot)
  bubble.querySelector('p')!.textContent = outcome.booked
  bubble.querySelector('.slots')!.outerHTML = '<span class="done">Booked</span>'
  $('#demo-lens').textContent = outcome.lens
  const row = [...document.querySelectorAll<HTMLElement>('#demo-day li')].find(li => li.querySelector('.n')?.textContent === name)
  if (row) {
    row.className = 'picked'
    row.querySelector('.t')!.textContent = when(slot.start).replace('Today ', '')
    row.querySelector('.s')!.textContent = 'client picked'
  }
})

const slider = $<HTMLInputElement>('#late')
typeLens($('#hero-lens'), scene(20).lens)
slider.addEventListener('input', () => renderDemo(Number(slider.value)))
renderDemo(Number(slider.value))

for (const el of document.querySelectorAll('[data-reveal]')) el.classList.add('pending')
const observer = new IntersectionObserver(
  entries => entries.filter(e => e.isIntersecting).forEach(e => (e.target.classList.remove('pending'), observer.unobserve(e.target))),
  { rootMargin: '0px 0px -10% 0px' },
)
document.querySelectorAll('[data-reveal]').forEach(el => observer.observe(el))
