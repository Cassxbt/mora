import { bookedFor, choices, lensAfter, scene, when, type Answers } from './demo.ts'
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
  answers = { confirmed: [], picks: [] }
  const s = scene(lateMin)
  $('#late-value').textContent = String(lateMin)
  $('#demo-lens').textContent = s.lens
  $('#demo-day').innerHTML = dayHtml(s)
  $('#demo-phone').innerHTML = phoneHtml(s)
}

// The client's side of the demo: confirm, or ask for another time and pick one. Each answer
// changes the day the next client is offered times from, and the lens shows what the stylist
// would now read.
let answers: Answers = { confirmed: [], picks: [] }

$('#demo-phone').addEventListener('click', event => {
  const button = (event.target as HTMLElement).closest('button')
  const bubble = button?.closest<HTMLElement>('[data-client]')
  if (!button || !bubble) return
  const name = bubble.dataset.client!
  const lateMin = Number(slider.value)
  if (button.hasAttribute('data-decline')) {
    bubble.querySelector('.buttons')!.outerHTML =
      `<span class="buttons slots">${choices(lateMin, name, answers).map(slot => `<button type="button" data-start="${slot.start}" data-end="${slot.end}">${when(slot.start)}</button>`).join('')}</span>`
    return
  }
  if (button.hasAttribute('data-accept')) {
    answers = { ...answers, confirmed: [...answers.confirmed, name] }
    bubble.querySelector('.buttons')!.outerHTML = '<span class="done">Confirmed</span>'
  } else {
    const slot = { start: Number(button.dataset.start), end: Number(button.dataset.end) }
    // Another client may have taken this time since these choices were shown.
    if (!choices(lateMin, name, answers).some(s => s.start === slot.start)) {
      bubble.querySelector('.slots')!.outerHTML = `<span class="buttons slots">${choices(lateMin, name, answers).map(s => `<button type="button" data-start="${s.start}" data-end="${s.end}">${when(s.start)}</button>`).join('')}</span>`
      return
    }
    answers = { ...answers, picks: [...answers.picks, { name, slot }] }
    bubble.querySelector('p')!.textContent = bookedFor(slot)
    bubble.querySelector('.slots')!.outerHTML = '<span class="done">Booked</span>'
    const row = [...document.querySelectorAll<HTMLElement>('#demo-day li')].find(li => li.querySelector('.n')?.textContent === name)
    if (row) {
      row.className = 'picked'
      row.querySelector('.t')!.textContent = when(slot.start).replace('Today ', '')
      row.querySelector('.s')!.textContent = 'client picked'
    }
  }
  $('#demo-lens').textContent = lensAfter(lateMin, answers)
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
