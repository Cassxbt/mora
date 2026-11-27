// The judge's demo day: open a sandbox, join it on Telegram, make Sam late, and watch Sam's lens.
// The page plays the glasses' part through the same endpoints the glasses use: a preview first,
// then a tap with three seconds to stop it, then the status that only shows what still needs Sam.

type Preview = { planId: string; freeAt: number; chair: string | null; canSend: boolean; confirmChair: boolean; moving: number; lens: string }
type Status = { lens: string; live: boolean }
type Sandbox = { key: string; code: string; startLink: string; profile: string }

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const STORE = 'mora.sandbox'
const UNDO_MS = 3000
const POLL_MS = 2000
const SCENES: Record<string, string> = {
  interview: 'Sam is a recruiter. Anna\'s interview is running over, and Ben, you and Chloe are next.',
  studio: 'Sam is a stylist. Anna is in the chair, and Ben, you and Chloe are booked after her.',
  calls: 'Sam is a founder on back-to-back calls. The call with Anna is running over; Ben, you and Chloe are next.',
}

let sandbox: Sandbox | null = load()
let preview: Preview | null = null
let sure = false
let countdown: ReturnType<typeof setTimeout> | undefined
let poll: ReturnType<typeof setInterval> | undefined

function load(): Sandbox | null {
  try {
    return JSON.parse(sessionStorage.getItem(STORE) ?? 'null') as Sandbox | null
  } catch {
    return null
  }
}

function save(value: Sandbox | null): void {
  try {
    if (value) sessionStorage.setItem(STORE, JSON.stringify(value))
    else sessionStorage.removeItem(STORE)
  } catch {
    // Without storage a reload simply starts a new demo day.
  }
}

class Ended extends Error {}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(sandbox ? { 'X-Mora-Key': sandbox.key } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (res.status === 401) throw new Ended()
  const json = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(json.error ?? 'Mora did not answer. Try again in a moment.')
  return json
}

function lens(text: string): void {
  $('#lens').textContent = text
}

function note(text: string): void {
  $('#tap-note').textContent = text
}

function show(): void {
  if (!sandbox) return
  $('#scene-note').textContent = SCENES[sandbox.profile] ?? ''
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-profile]')) {
    button.classList.toggle('ghost', button.dataset.profile !== sandbox.profile)
  }
  $<HTMLAnchorElement>('#join').href = sandbox.startLink
  $('#step-join').hidden = false
  $('#step-late').hidden = false
  $('#glasses').hidden = false
  $('#glasses-cmd').textContent =
    `npm i @evenrealities/evenhub-simulator@0.9.5\nnode node_modules/@evenrealities/evenhub-simulator/bin/index.js \\\n  "${location.origin}/lens/?pair=${sandbox.code}"`
}

function ended(): void {
  stopPolling()
  sandbox = null
  save(null)
  $('#step-join').hidden = true
  $('#step-late').hidden = true
  $('#glasses').hidden = true
  $('#scene-note').textContent = 'That demo day ended after 30 idle minutes. Pick a day to start a new one.'
}

async function fail(error: unknown): Promise<void> {
  if (error instanceof Ended) return ended()
  note(error instanceof Error ? error.message : 'Something went wrong. Try again.')
}

async function open(profile: string): Promise<void> {
  $('#scene-note').textContent = 'Opening a private demo day...'
  try {
    sandbox = await api<Sandbox>('/sandbox', { profile })
  } catch (error) {
    $('#scene-note').textContent = error instanceof Error ? error.message : 'Could not open a demo day.'
    return
  }
  save(sandbox)
  preview = null
  sure = false
  show()
  await refresh()
}

async function propose(late: number | null): Promise<void> {
  disarm()
  stopPolling()
  const query = new URLSearchParams()
  if (late) query.set('late', String(late))
  else if (preview) query.set('freeAt', String(preview.freeAt))
  if (preview?.chair) query.set('chair', preview.chair)
  if (sure) query.set('sure', '1')
  try {
    preview = await api<Preview>(`/preview?${query}`)
  } catch (error) {
    return fail(error)
  }
  lens(preview.lens)
  const tap = $<HTMLButtonElement>('#tap')
  tap.disabled = !preview.canSend && !preview.confirmChair
  tap.textContent = preview.confirmChair ? 'Tap to confirm who Sam is with' : 'Tap to send'
  note(
    preview.confirmChair
      ? 'More than one person could be with Sam, so the first tap only confirms who.'
      : preview.canSend
        ? `This tells ${preview.moving} ${preview.moving === 1 ? 'person' : 'people'}. You get 3 seconds to stop it.`
        : 'Nothing to send at this delay. Try a longer one.',
  )
}

function tap(): void {
  if (!preview) return
  if (countdown) return disarm()
  if (preview.confirmChair) {
    sure = true
    void propose(null)
    return
  }
  if (!preview.canSend) return
  const plan = preview
  lens(`Sending to ${plan.moving} in 3s\n\nTap to stop`)
  $('#tap').textContent = 'Stop'
  note('Tap again to stop. Nothing has been written yet.')
  countdown = setTimeout(() => void send(plan), UNDO_MS)
}

function disarm(): void {
  if (!countdown) return
  clearTimeout(countdown)
  countdown = undefined
  $('#tap').textContent = 'Tap to send'
  if (preview) lens(preview.lens)
  note('Stopped. Nothing was sent.')
}

async function send(plan: Preview): Promise<void> {
  countdown = undefined
  const button = $<HTMLButtonElement>('#tap')
  button.disabled = true
  button.textContent = 'Tap to send'
  lens('Moving bookings...')
  try {
    const result = await api<{ stale?: Preview }>('/commit', { planId: plan.planId, freeAt: plan.freeAt, chair: plan.chair, sure })
    if (result.stale) {
      preview = result.stale
      lens(`Day changed. Check again:\n${result.stale.lens}`)
      button.disabled = false
      return
    }
  } catch (error) {
    return fail(error)
  }
  sure = false
  preview = null
  const status = await refresh()
  note(
    status?.lens.includes('Guest: no Telegram')
      ? 'Sent, but you have not pressed Start in Telegram, so Mora could not reach you and Sam\'s lens says to call you. Join in step 2, then make Sam late again.'
      : 'Sent. Check your phone: answer "That works" or "Need another time", and watch Sam\'s lens.',
  )
  startPolling()
}

async function refresh(): Promise<Status | null> {
  try {
    const status = await api<Status>('/status')
    lens(status.lens)
    return status
  } catch (error) {
    await fail(error)
    return null
  }
}

function startPolling(): void {
  stopPolling()
  poll = setInterval(() => void refresh(), POLL_MS)
}

function stopPolling(): void {
  clearInterval(poll)
  poll = undefined
}

document.addEventListener('click', event => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button')
  if (!button) return
  if (button.dataset.profile) return void open(button.dataset.profile)
  if (button.dataset.late) return void propose(Number(button.dataset.late))
  if (button.id === 'tap') tap()
})

if (sandbox) {
  show()
  void refresh().then(() => sandbox && startPolling())
}
