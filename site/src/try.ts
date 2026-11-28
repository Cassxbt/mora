// The judge's demo day: open a sandbox, join it on Telegram, make Sam late, and watch Sam's lens.
// The page plays the glasses' part through the same endpoints the glasses use: a preview first,
// then a tap with three seconds to stop it, then the status that only shows what still needs Sam.

type Preview = {
  planId: string
  freeAt: number
  chair: string | null
  chairLabel: string | null
  chairOptions: string[]
  canSend: boolean
  confirmChair: boolean
  moving: number
  lens: string
}
type Status = { lens: string; live: boolean }
type Sandbox = { key: string; code: string; startLink: string; profile: string }

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const STORE = 'mora.sandbox'
const UNDO_MS = 3000
const POLL_MS = 2000
// An open tab must not keep a demo day alive forever; any click starts watching again.
const POLL_FOR_MS = 10 * 60_000
const SCENES: Record<string, string> = {
  interview: "Sam is a recruiter. Anna's interview is running over, and Ben, you and Chloe are next.",
  studio: 'Sam is a stylist. Anna is in the chair, and Ben, you and Chloe are booked after her.',
  calls: 'Sam is a founder on back-to-back calls. The call with Anna is running over; Ben, you and Chloe are next.',
}

let sandbox: Sandbox | null = load()
// The plan on the lens. Null while a new one is loading, so a tap can only ever send what is shown.
let preview: Preview | null = null
let sure = false
let request = 0
let countdown: ReturnType<typeof setTimeout> | undefined
let poll: ReturnType<typeof setInterval> | undefined
let pollUntil = 0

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
  let res: Response
  try {
    res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(sandbox ? { 'X-Mora-Key': sandbox.key } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new Error("Can't reach Mora right now. Check your connection and try again.")
  }
  if (res.status === 401) throw new Ended()
  const json = (await res.json().catch(() => ({}))) as T & { error?: string }
  // Rate limits and full seats come with a sentence written for people; anything else does not.
  if (res.status === 429 || res.status === 503) throw new Error(`${capitalise(json.error ?? 'Mora is busy')}.`)
  if (!res.ok) throw new Error('Mora could not finish that. Try again in a moment.')
  return json
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

// The server's idle line talks to a wearer who scrolls; on this page Sam's delay is a button.
function lens(text: string): void {
  $('#lens').textContent = text.replace('Scroll when you are running late.', 'Pick how late Sam is running.')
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
  preview = null
  save(null)
  $('#step-join').hidden = true
  $('#step-late').hidden = true
  $('#glasses').hidden = true
  $('#scene-note').textContent = 'That demo day has ended: they close after 30 idle minutes. Pick a day to start a new one.'
}

function fail(error: unknown): void {
  if (error instanceof Ended) return ended()
  note(error instanceof Error ? error.message : 'Something went wrong. Try again.')
}

async function open(profile: string): Promise<void> {
  // A new day ends everything belonging to the old one: a pending send never lands in the new day.
  disarm()
  stopPolling()
  request++
  preview = null
  render()
  const scenes = document.querySelectorAll<HTMLButtonElement>('[data-profile]')
  for (const button of scenes) button.disabled = true
  $('#scene-note').textContent = 'Opening a private demo day...'
  try {
    sandbox = await api<Sandbox>('/sandbox', { profile })
  } catch (error) {
    $('#scene-note').textContent = error instanceof Error ? error.message : 'Could not open a demo day.'
    return
  } finally {
    for (const button of scenes) button.disabled = false
  }
  save(sandbox)
  preview = null
  sure = false
  render()
  show()
  await refresh()
}

// The tap and "With someone else" buttons always describe the plan on the lens, or are off.
function render(): void {
  const tap = $<HTMLButtonElement>('#tap')
  const other = $<HTMLButtonElement>('#other')
  tap.disabled = !preview || (!preview.canSend && !preview.confirmChair)
  tap.textContent = preview?.confirmChair && preview.chairLabel ? `Tap if Sam is with ${preview.chairLabel}` : 'Tap to send'
  other.hidden = !preview || preview.chairOptions.length < 2
}

async function propose(options: { late?: number; chair?: string } = {}): Promise<void> {
  disarm()
  stopPolling()
  const base = preview
  const ticket = ++request
  preview = null
  render()
  const query = new URLSearchParams()
  if (options.late) query.set('late', String(options.late))
  else if (base) query.set('freeAt', String(base.freeAt))
  const chair = options.chair ?? base?.chair
  if (chair) query.set('chair', chair)
  if (sure) query.set('sure', '1')
  let next: Preview
  try {
    next = await api<Preview>(`/preview?${query}`)
  } catch (error) {
    if (ticket === request) fail(error)
    return
  }
  // A newer choice was made while this one loaded; only the newest plan reaches the lens.
  if (ticket !== request) return
  preview = next
  lens(next.lens)
  render()
  note(
    next.confirmChair
      ? `More than one person could be with Sam, so the first tap only confirms who. Not ${next.chairLabel}? Choose "With someone else".`
      : next.canSend
        ? `This tells ${next.moving} ${next.moving === 1 ? 'person' : 'people'}. You get 3 seconds to stop it.`
        : 'Nothing to send at this delay. Try a longer one.',
  )
}

function tap(): void {
  if (countdown) return disarm()
  if (!preview) return
  if (preview.confirmChair) {
    sure = true
    void propose()
    return
  }
  if (!preview.canSend) return
  const plan = preview
  lens(`Sending to ${plan.moving} in 3s\n\nTap to stop`)
  $('#tap').textContent = 'Stop'
  $<HTMLButtonElement>('#other').hidden = true
  note('Tap again to stop. Nothing has been written yet.')
  countdown = setTimeout(() => void send(plan), UNDO_MS)
}

// "With someone else": the next person who could be with Sam, exactly as the glasses menu does it.
function someoneElse(): void {
  if (!preview || preview.chairOptions.length < 2) return
  const options = preview.chairOptions
  sure = true
  void propose({ chair: options[(options.indexOf(preview.chair ?? '') + 1) % options.length] })
}

function disarm(): void {
  if (!countdown) return
  clearTimeout(countdown)
  countdown = undefined
  if (preview) lens(preview.lens)
  render()
  note('Stopped. Nothing was sent.')
}

async function send(plan: Preview): Promise<void> {
  countdown = undefined
  const ticket = ++request
  preview = null
  render()
  lens('Moving bookings...')
  let result: { stale?: Preview }
  try {
    result = await api<{ stale?: Preview }>('/commit', { planId: plan.planId, freeAt: plan.freeAt, chair: plan.chair, sure })
  } catch (error) {
    if (ticket === request) fail(error)
    return
  }
  // The judge switched days while this was in flight: its answer belongs to a day no longer shown.
  if (ticket !== request) return
  if (result.stale) {
    preview = result.stale
    lens(`Day changed. Check again:\n${result.stale.lens}`)
    render()
    return
  }
  sure = false
  const status = await refresh()
  note(
    status?.lens.includes('Guest: no Telegram')
      ? "Sent. You haven't pressed Start in Telegram yet: do it now (step 2) and the message reaches you there."
      : 'Sent. Check your phone: answer "That works" or "Need another time", and watch Sam\'s lens.',
  )
  startPolling()
}

async function refresh(): Promise<Status | null> {
  try {
    const status = await api<Status>('/status')
    lens(status.lens)
    if (!status.live && poll) stopPolling()
    return status
  } catch (error) {
    fail(error)
    return null
  }
}

function startPolling(): void {
  stopPolling()
  pollUntil = Date.now() + POLL_FOR_MS
  poll = setInterval(() => {
    if (document.hidden) return
    if (Date.now() > pollUntil) return stopPolling()
    void refresh()
  }, POLL_MS)
}

function stopPolling(): void {
  clearInterval(poll)
  poll = undefined
}

document.addEventListener('click', event => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button')
  if (!button || button.disabled) return
  if (button.dataset.profile) return void open(button.dataset.profile)
  if (button.dataset.late) return void propose({ late: Number(button.dataset.late) })
  if (button.id === 'tap') return tap()
  if (button.id === 'other') return someoneElse()
})

// Coming back to the tab catches up at once rather than waiting for the next poll.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && poll) void refresh()
})

if (sandbox) {
  render()
  show()
  void refresh().then(status => status?.live && startPolling())
}
