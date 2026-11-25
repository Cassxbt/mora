import { scene } from './demo.ts'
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
