import {
  AudioInputSource,
  waitForEvenAppBridge,
  CreateStartUpPageContainer,
  MenuContainerProperty,
  MenuItemProperty,
  OsEventTypeList,
  TextContainerProperty,
  TextContainerUpgrade,
  type EvenHubEvent,
} from '@evenrealities/even_hub_sdk'

const API = import.meta.env.VITE_MORA_API ?? 'http://localhost:8787'
const KEY_STORAGE = 'mora.deviceKey'
const STEP_MS = 5 * 60_000
const SCROLL_SETTLE_MS = 300
const UNDO_MS = 3000
// A tap on a lens the wearer has not had time to read is not a decision.
const MIN_READ_MS = 700
const STATUS_POLL_MS = 3000
const HINT_MS = 1500
const TIMEOUT_MS = { read: 8000, commit: 20000, hear: 15000 }
const LISTEN_MAX_MS = 8000
const MENU_LISTEN_MS = 4000
// Shorter than this is a slip of the finger, not speech: 0.4 s of 16 kHz 16-bit mono.
const MIN_SPEECH_BYTES = 12_800

type Preview = { planId: string; freeAt: number; chair: string | null; chairOptions: string[]; canSend: boolean; confirmChair: boolean; moving: number; lens: string }
type Status = { lens: string; live: boolean; op: { planId: string } | null }
type CommitResult = { stale: Preview } | { op: unknown }
// `note`: the server understood but will not guess, e.g. a time that has already passed.
type HearResult = { heard: unknown; preview?: Preview; note?: string }

const MENU = { late10: 1, late20: 2, late30: 3, switchChair: 4, refresh: 5, voice: 6 } as const

class Unpaired extends Error {}

const phoneState = document.querySelector<HTMLParagraphElement>('#state')!
const pairForm = document.querySelector<HTMLFormElement>('#pair')!

const bridge = await waitForEvenAppBridge()
await bridge.createStartUpPageContainer(
  new CreateStartUpPageContainer({
    containerTotalNum: 1,
    textObject: [
      new TextContainerProperty({
        xPosition: 0,
        yPosition: 0,
        width: 576,
        height: 288,
        borderWidth: 0,
        borderColor: 5,
        paddingLength: 8,
        containerID: 1,
        containerName: 'lens',
        content: 'Mora\n\nReading your day...',
        isEventCapture: 1,
      }),
    ],
    menuObject: new MenuContainerProperty({
      menuItems: [
        new MenuItemProperty({ itemName: 'Say how late', itemID: MENU.voice }),
        new MenuItemProperty({ itemName: 'Running 10 late', itemID: MENU.late10 }),
        new MenuItemProperty({ itemName: 'Running 20 late', itemID: MENU.late20 }),
        new MenuItemProperty({ itemName: 'Running 30 late', itemID: MENU.late30 }),
        new MenuItemProperty({ itemName: 'With someone else', itemID: MENU.switchChair }),
        new MenuItemProperty({ itemName: 'Refresh', itemID: MENU.refresh }),
      ],
    }),
  }),
)

type Screen = 'loading' | 'preview' | 'countdown' | 'sending' | 'listening' | 'hearing' | 'status' | 'error'

let screen: Screen = 'loading'
let shownAt = 0
let lastLens = ''
// What the current screen says, so a hint can give it back.
let base = ''
let hintTimer: ReturnType<typeof setTimeout> | undefined
let preview: Preview | null = null
// The wearer said who they are with (a tap on the question, or "With someone else").
let chairSure = false
let target: number | null = null
let request = 0
let loading = 0
let scrollTimer: ReturnType<typeof setTimeout> | undefined
let countdown: ReturnType<typeof setTimeout> | undefined
let poll: ReturnType<typeof setInterval> | undefined
let listening: { chunks: Uint8Array[]; timer: ReturnType<typeof setTimeout> } | null = null
// Where a hold to talk began, so saying nothing returns the wearer exactly there.
let heardFrom: Screen = 'preview'

function render(content: string): void {
  lastLens = content
  void bridge.textContainerUpgrade(new TextContainerUpgrade({ containerID: 1, containerName: 'lens', content }))
}

function show(next: Screen, content: string): void {
  screen = next
  base = content
  clearTimeout(hintTimer)
  if (content === lastLens) return
  shownAt = Date.now()
  render(content)
}

// Every gesture gets a visible answer, even one that changes nothing (an Even Hub store rule).
// A hint is not new content to read, so it never delays the next tap, and it is never shown over
// the countdown, where a tap must always be able to stop the send.
function hint(note: string): void {
  if (screen === 'countdown') return
  clearTimeout(hintTimer)
  render(note)
  hintTimer = setTimeout(() => {
    if (lastLens !== note) return
    // What comes back is new to the eye, so it gets the same reading time as anything else.
    shownAt = Date.now()
    render(base)
  }, HINT_MS)
}

const BUSY = 'One moment...'
const PAIR_HINT = 'Enter the pairing code\non your phone first'

async function api<T>(path: string, timeoutMs: number, body?: unknown): Promise<T> {
  const binary = body instanceof Uint8Array
  let res: Response
  try {
    res = await fetch(`${API}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        'Content-Type': binary ? 'application/octet-stream' : 'application/json',
        'X-Mora-Key': localStorage.getItem(KEY_STORAGE) ?? '',
      },
      body: binary ? (body as Uint8Array<ArrayBuffer>) : body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    throw new Error('offline')
  }
  if (res.status === 401) throw new Unpaired()
  if (!res.ok) throw new Error('server')
  return (await res.json()) as T
}

// Every failure maps to fixed copy that tells the wearer what is true and what to do.
function showFailure(error: unknown, after: 'read' | 'commit'): void {
  if (error instanceof Unpaired) return requestPairing()
  const what = after === 'commit' ? 'Checking what happened...' : 'Nothing was changed.'
  show('error', `Cannot reach Mora\n${what}\n\nTap to try again`)
}

async function showPreview(options: { freeAt?: number; late?: number; chair?: string | null } = {}): Promise<void> {
  const ticket = ++request
  const query = new URLSearchParams()
  if (options.freeAt) query.set('freeAt', String(options.freeAt))
  if (options.late) query.set('late', String(options.late))
  if (options.chair === null) chairSure = false
  const chair = options.chair === undefined ? preview?.chair : options.chair
  if (chair) query.set('chair', chair)
  if (chairSure) query.set('sure', '1')
  loading++
  try {
    const next = await api<Preview>(`/preview?${query}`, TIMEOUT_MS.read)
    if (ticket !== request) return
    // A plan the wearer has not seen yet must never ride on a countdown armed for the old one.
    if (countdown) disarm()
    preview = next
    // Swipes made while this was loading stay authoritative.
    if (!scrollTimer) target = next.freeAt
    stopPolling()
    // While the mic is open the lens keeps saying so; the plan is kept for after.
    if (!listening) show('preview', next.lens)
  } catch (error) {
    if (ticket === request) showFailure(error, 'read')
  } finally {
    loading--
  }
}

// Swipes accumulate locally; only the settled target is planned against the calendar.
function nudge(direction: 1 | -1): void {
  if (screen === 'status') return hint('Tap to plan a new delay')
  if (screen === 'error') return hint('Tap to try again')
  if (screen === 'sending' || screen === 'hearing' || screen === 'loading') return hint(BUSY)
  if (screen !== 'preview' || target === null) return
  // The server plans no earlier than the next five-minute mark, so a swipe below it would come
  // back as the same plan and look like nothing happened.
  if (direction === -1 && target <= Math.ceil(Date.now() / STEP_MS) * STEP_MS) return hint("Can't plan earlier than now")
  target = Math.max(Date.now(), target + direction * STEP_MS)
  clearTimeout(scrollTimer)
  scrollTimer = setTimeout(() => {
    scrollTimer = undefined
    void showPreview({ freeAt: target ?? undefined })
  }, SCROLL_SETTLE_MS)
}

function arm(): void {
  if (listening) return
  // Only the plan on the lens can be sent: not while a swipe or a newer preview is pending.
  if (scrollTimer || loading > 0) return hint('Updating the plan...')
  if (!preview?.canSend) return hint('Nothing to send.\nScroll to change the time.')
  const plan = preview
  show('countdown', `Sending to ${plan.moving} in 3s\n\nTap to stop`)
  countdown = setTimeout(() => void send(plan), UNDO_MS)
}

function disarm(): void {
  clearTimeout(countdown)
  countdown = undefined
  if (preview && screen === 'countdown') show('preview', preview.lens)
}

async function send(plan: Preview): Promise<void> {
  countdown = undefined
  request++
  show('sending', 'Moving bookings...')
  try {
    const result = await api<CommitResult>('/commit', TIMEOUT_MS.commit, { planId: plan.planId, freeAt: plan.freeAt, chair: plan.chair, sure: chairSure })
    if ('stale' in result) {
      preview = result.stale
      target = result.stale.freeAt
      show('preview', result.stale.lens)
      hint('Day changed.\nCheck the new plan.')
      return
    }
    // Who the wearer is with is settled for this change only; the next delay asks afresh. The sent
    // plan is forgotten too, so nothing can bring it back onto the lens as if it were new.
    chairSure = false
    preview = null
    await showStatus()
  } catch (error) {
    showFailure(error, 'commit')
    const ticket = request
    setTimeout(() => void confirmOutcome(plan, ticket), 2000)
  }
}

// After a lost reply, only this plan's own record may speak for it; an older change never does.
// Retrying is safe: the server replays the same plan rather than applying it twice.
// Once the wearer has moved on (a tap to plan again), this check has nothing left to say.
async function confirmOutcome(plan: Preview, ticket: number): Promise<void> {
  const current = () => ticket === request && screen === 'error'
  if (!current()) return
  try {
    const status = await api<Status>('/status', TIMEOUT_MS.read)
    if (!current()) return
    if (status.op?.planId === plan.planId) return showStatus()
    show('error', 'Mora has no record of this change.\n\nTap to plan again')
  } catch (error) {
    showFailure(error, 'commit')
  }
}

async function showStatus(): Promise<void> {
  try {
    const status = await api<Status>('/status', TIMEOUT_MS.read)
    show('status', status.lens)
    if (status.live && !poll) poll = setInterval(() => void refreshStatus(), STATUS_POLL_MS)
    if (!status.live) stopPolling()
  } catch (error) {
    showFailure(error, 'read')
  }
}

async function refreshStatus(): Promise<void> {
  if (screen !== 'status') return stopPolling()
  try {
    const status = await api<Status>('/status', TIMEOUT_MS.read)
    if (screen === 'status') show('status', status.lens)
    if (!status.live) stopPolling()
  } catch {
    // The last lens stays up; the next poll tries again.
  }
}

function stopPolling(): void {
  clearInterval(poll)
  poll = undefined
}

// Hold the temple (or pick "Say how late"), say "twenty minutes", let go. Speech only picks the
// time: the preview still shows exactly who moves, and nothing is sent without a tap.
async function listen(windowMs = LISTEN_MAX_MS): Promise<void> {
  if (listening || screen === 'sending' || screen === 'countdown' || screen === 'hearing') return
  heardFrom = screen
  listening = { chunks: [], timer: setTimeout(() => void hear(), windowMs) }
  show('listening', 'Listening...\n\nSay how late, like "twenty minutes"')
  try {
    await bridge.audioControl(true, AudioInputSource.Glasses)
  } catch {
    clearTimeout(listening?.timer)
    listening = null
    notice('Microphone unavailable.\nSwipe to set the time.')
  }
}

async function stopMic(): Promise<Uint8Array[]> {
  if (!listening) return []
  const { chunks, timer } = listening
  listening = null
  clearTimeout(timer)
  // The glasses stop streaming either way; a failed "off" must not strand the lens on "Listening".
  await bridge.audioControl(false).catch(() => undefined)
  return chunks
}

// Leaving, an exit request or the menu opening: the mic closes and what was heard is dropped.
async function dropMic(): Promise<void> {
  if (!listening) return
  await stopMic()
  returnFromMic()
}

function returnFromMic(): void {
  if (heardFrom === 'status') return void showStatus()
  if (preview) show('preview', preview.lens)
  else void showPreview()
}

async function hear(): Promise<void> {
  const chunks = await stopMic()
  const size = chunks.reduce((total, c) => total + c.length, 0)
  if (size < MIN_SPEECH_BYTES) return returnFromMic()
  const audio = new Uint8Array(size)
  chunks.reduce((offset, c) => (audio.set(c, offset), offset + c.length), 0)
  const ticket = ++request
  show('hearing', 'Got it...')
  try {
    const query = new URLSearchParams()
    if (preview?.chair) query.set('chair', preview.chair)
    if (chairSure) query.set('sure', '1')
    const result = await api<HearResult>(`/hear?${query}`, TIMEOUT_MS.hear, audio)
    if (ticket !== request) return
    if (!result.preview) return notice(`${result.note ?? "Didn't catch that."}\nSay "twenty minutes".`)
    preview = result.preview
    target = result.preview.freeAt
    show('preview', result.preview.lens)
  } catch (error) {
    if (ticket !== request) return
    if (error instanceof Unpaired || !preview) return showFailure(error, 'read')
    notice('Voice is unavailable.\nSwipe to set the time.')
  }
}

// Something the wearer should read without losing the plan: shown over it for a moment, so a
// full preview never grows past the ten lines the lens can hold.
function notice(text: string): void {
  if (!preview) return show('error', text)
  show('preview', preview.lens)
  hint(text)
}

function switchChair(): void {
  if (screen !== 'preview' || !preview) return hint('Plan a delay first')
  if (preview.chairOptions.length < 2) return hint('Only one person\ncould be with you.')
  const next = preview.chairOptions[(preview.chairOptions.indexOf(preview.chair ?? '') + 1) % preview.chairOptions.length]
  chairSure = true
  void showPreview({ chair: next, freeAt: target ?? undefined })
}

// The SDK drops eventType 0 (a tap) on the wire, and also drops event types it does not know.
// Only a bare envelope with no exit or motion payload is read as a tap.
function isTap(event: EvenHubEvent): boolean {
  const sys = event.sysEvent as (Record<string, unknown> & { eventType?: OsEventTypeList }) | undefined
  const text = event.textEvent as { eventType?: OsEventTypeList } | undefined
  if (text) return (text.eventType ?? OsEventTypeList.CLICK_EVENT) === OsEventTypeList.CLICK_EVENT
  if (!sys || sys.systemExitReasonCode !== undefined || sys.imuData !== undefined) return false
  return (sys.eventType ?? OsEventTypeList.CLICK_EVENT) === OsEventTypeList.CLICK_EVENT
}

const kind = (event: EvenHubEvent) => event.sysEvent?.eventType ?? event.textEvent?.eventType

bridge.onEvenHubEvent(event => {
  if (event.audioEvent) {
    listening?.chunks.push(event.audioEvent.audioPcm)
    return
  }
  // Until the phone has paired, every gesture points back to the pairing step and the mic stays shut.
  const unpaired = !pairForm.hidden
  if (event.menuItemClickEvent) {
    if (unpaired) return hint(PAIR_HINT)
    // A send in flight owns the lens until its result is shown.
    if (screen === 'sending') return
    if (countdown) disarm()
    const id = event.menuItemClickEvent.itemID
    // From the status screen a preset starts a new plan, so the chair is worked out afresh.
    if (id === MENU.late10 || id === MENU.late20 || id === MENU.late30) void showPreview({ late: id * 10, ...(screen === 'preview' ? {} : { chair: null }) })
    if (id === MENU.switchChair) switchChair()
    if (id === MENU.refresh) void (screen === 'status' ? showStatus() : showPreview())
    if (id === MENU.voice) void listen(MENU_LISTEN_MS)
    return
  }
  const type = kind(event)
  // FOREGROUND_ENTER / EXIT mean the OS menu opened / closed over the page, not that the app came
  // or went (Even's contextual-menu docs). The app itself leaves with SYSTEM_EXIT or ABNORMAL_EXIT.
  const exiting =
    type === OsEventTypeList.DOUBLE_CLICK_EVENT || type === OsEventTypeList.SYSTEM_EXIT_EVENT || type === OsEventTypeList.ABNORMAL_EXIT_EVENT
  const menuOpened = type === OsEventTypeList.FOREGROUND_ENTER_EVENT
  // A pending send and an open mic never survive the menu, an exit request or the app closing.
  if ((exiting || menuOpened) && countdown) disarm()
  if (exiting || menuOpened) void dropMic()
  if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) return void bridge.shutDownPageContainer(1)
  if (exiting) return stopPolling()
  if (menuOpened || type === OsEventTypeList.FOREGROUND_EXIT_EVENT) return
  if (unpaired) {
    const gesture =
      type === OsEventTypeList.LONG_PRESS_EVENT || type === OsEventTypeList.SCROLL_TOP_EVENT || type === OsEventTypeList.SCROLL_BOTTOM_EVENT || isTap(event)
    return gesture ? hint(PAIR_HINT) : undefined
  }
  if (type === OsEventTypeList.LONG_PRESS_EVENT) {
    if (screen === 'sending' || screen === 'hearing') return hint(BUSY)
    // A deliberate hold means the wearer wants to change the time: a pending send stops first.
    if (countdown) disarm()
    return void listen()
  }
  if (type === OsEventTypeList.LONG_PRESS_RELEASE_EVENT) return void (listening ? hear() : undefined)
  if (type === OsEventTypeList.SCROLL_BOTTOM_EVENT) return nudge(1)
  if (type === OsEventTypeList.SCROLL_TOP_EVENT) return nudge(-1)
  if (!isTap(event)) return
  // Stopping a send is always allowed, however soon after arming: cancelling is the safe direction.
  if (screen === 'countdown') return disarm()
  // A notice is covering the screen: the tap shows what is underneath, and never acts on it unseen.
  if (lastLens !== base) {
    clearTimeout(hintTimer)
    shownAt = Date.now()
    return render(base)
  }
  if (Date.now() - shownAt < MIN_READ_MS) return

  if (listening) return void hear()
  if (screen === 'preview' && preview?.confirmChair && !loading) {
    chairSure = true
    return void showPreview({ freeAt: target ?? undefined })
  }
  if (screen === 'preview') return arm()
  if (screen === 'status' || screen === 'error') return void showPreview({ chair: null })
  hint(BUSY)
})

// The phone app may suspend this page (screen locked, app in the background) or lose the network.
// Coming back re-reads the day rather than leaving an old plan on the lens.
function resume(): void {
  if (countdown || listening || screen === 'sending' || screen === 'hearing') return
  if (screen === 'status') return void showStatus()
  if (screen === 'preview') return void showPreview({ freeAt: target ?? undefined })
  if (screen === 'error' && !pairForm.hidden) return
  void start()
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') resume()
})
window.addEventListener('online', resume)

function requestPairing(): void {
  phoneState.textContent = 'Enter the 6-digit pairing code shown by your Mora server.'
  pairForm.hidden = false
  show('error', 'Pair Mora first\n\nOpen Mora on your phone\nand enter the pairing code')
}

async function pair(code: string): Promise<boolean> {
  try {
    const res = await fetch(`${API}/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
      signal: AbortSignal.timeout(TIMEOUT_MS.read),
    })
    if (res.status === 429) {
      phoneState.textContent = 'Too many tries. Wait a minute, then try again.'
      return false
    }
    if (!res.ok) {
      phoneState.textContent = 'That code did not match. Try again.'
      return false
    }
    localStorage.setItem(KEY_STORAGE, ((await res.json()) as { key: string }).key)
  } catch {
    phoneState.textContent = 'Cannot reach your Mora server.'
    return false
  }
  pairForm.hidden = true
  phoneState.textContent = 'Paired. Mora is on your glasses.'
  return true
}

pairForm.addEventListener('submit', async event => {
  event.preventDefault()
  if (await pair(document.querySelector<HTMLInputElement>('#code')!.value.trim())) await start()
})

// Opening Mora first shows anything that still needs the wearer, then today's plan.
async function start(): Promise<void> {
  try {
    const status = await api<Status>('/status', TIMEOUT_MS.read)
    if (status.live) return showStatus()
  } catch (error) {
    if (error instanceof Unpaired) return requestPairing()
  }
  await showPreview()
}

// A pairing link (or QR code) carries the code as ?pair=123456; it is removed from the URL once used.
const linkCode = new URLSearchParams(location.search).get('pair')
if (linkCode) {
  history.replaceState(null, '', location.pathname)
  await pair(linkCode)
}
phoneState.textContent = 'Mora is on your glasses.'
await start()
console.log('[mora] ready')
