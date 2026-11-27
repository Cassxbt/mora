// A pair of G2 glasses on a virtual clock: the real app bundle runs against a fake bridge,
// a scripted server and timers that only move when a test says so.

const real = { setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, now: Date.now, fetch: globalThis.fetch }
let boots = 0

export const PREVIEW = (over = {}) => ({
  planId: 'aaaaaaaaaaaa',
  freeAt: 5_000_000,
  chair: 'anna',
  chairOptions: ['anna', 'ben'],
  canSend: true,
  confirmChair: false,
  moving: 2,
  lens: 'PREVIEW',
  ...over,
})

// A server that answers every endpoint sensibly; tests override single routes.
export const server = (over = {}) => (path, body) => {
  const route = Object.keys(over).find(prefix => path.startsWith(prefix))
  if (route) return over[route](body, path)
  if (path.startsWith('/status')) return { json: { lens: 'STATUS', live: false, op: null } }
  if (path.startsWith('/preview')) return { json: PREVIEW() }
  if (path.startsWith('/commit')) return { json: { op: { planId: 'aaaaaaaaaaaa' } } }
  return { status: 404, json: {} }
}

export const events = {
  tap: () => ({ sysEvent: { eventType: 0 } }),
  bareTap: () => ({ sysEvent: {} }),
  swipeDown: () => ({ textEvent: { eventType: 2 } }),
  swipeUp: () => ({ textEvent: { eventType: 1 } }),
  doubleTap: () => ({ sysEvent: { eventType: 3 } }),
  // Even's docs: FOREGROUND_ENTER / EXIT are the OS menu opening and closing over the page.
  menuOpened: () => ({ sysEvent: { eventType: 4 } }),
  menuClosed: () => ({ sysEvent: { eventType: 5 } }),
  appClosed: () => ({ sysEvent: { eventType: 7 } }),
  imu: () => ({ sysEvent: { imuData: { x: 1, y: 0, z: 0 } } }),
  exitCode: () => ({ sysEvent: { systemExitReasonCode: 1 } }),
  hold: () => ({ sysEvent: { eventType: 9 } }),
  release: () => ({ sysEvent: { eventType: 10 } }),
  audio: bytes => ({ audioEvent: { source: 0, audioPcm: new Uint8Array(bytes) } }),
  menu: itemID => ({ menuItemClickEvent: { itemID } }),
}

export async function boot({ route = server(), storage = { 'mora.deviceKey': 'key' }, search = '' } = {}) {
  let now = 1_000_000
  let nextId = 0
  const timers = new Map()
  const schedule = (fn, ms, every) => {
    const id = ++nextId
    timers.set(id, { id, at: now + ms, fn, every })
    return id
  }
  globalThis.setTimeout = (fn, ms = 0) => schedule(fn, ms)
  globalThis.setInterval = (fn, ms) => schedule(fn, ms, ms)
  globalThis.clearTimeout = globalThis.clearInterval = id => timers.delete(id)
  Date.now = () => now
  AbortSignal.timeout = () => new AbortController().signal

  const settle = async () => {
    for (let i = 0; i < 8; i++) await new Promise(r => real.setImmediate(r))
  }
  const advance = async ms => {
    const end = now + ms
    for (;;) {
      await settle()
      const due = [...timers.values()].filter(t => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (!due) break
      now = Math.max(now, due.at)
      if (due.every) due.at = now + due.every
      else timers.delete(due.id)
      due.fn()
    }
    now = end
    await settle()
  }

  const lens = []
  const requests = []
  const exits = []
  const mic = []
  let handler
  const store = new Map(Object.entries(storage))
  globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
  globalThis.location = { search, pathname: '/' }
  globalThis.history = { replaceState() {} }
  const element = () => ({ textContent: '', hidden: true, value: '', addEventListener() {} })
  const page = { '#state': element(), '#pair': element(), '#code': element() }
  const listeners = {}
  const listen = (type, fn) => (listeners[type] = fn)
  globalThis.document = { querySelector: selector => page[selector], visibilityState: 'visible', addEventListener: listen }
  globalThis.window = { addEventListener: listen }

  globalThis.fetch = (url, init = {}) =>
    new Promise((resolve, reject) => {
      const path = String(url).replace('http://mora.test', '')
      const request = { path, body: init.body, contentType: init.headers?.['Content-Type'], at: now }
      requests.push(request)
      const answer = route(path, init.body, request)
      schedule(() => {
        if (answer.fail) return reject(new Error('offline'))
        const status = answer.status ?? 200
        resolve({ status, ok: status < 400, json: async () => answer.json })
      }, answer.latency ?? 50)
    })

  globalThis.__bridge = {
    createStartUpPageContainer: async page => (lens.push(page.textObject[0].content), 0),
    textContainerUpgrade: async update => (lens.push(update.content), true),
    onEvenHubEvent: h => (handler = h),
    shutDownPageContainer: async mode => exits.push(mode),
    audioControl: async (on, source) => mic.push(on ? `on:${source}` : 'off'),
  }

  // The app's top-level awaits need the clock to move, so time runs until it has started.
  let started = false
  import(`./.build/main.mjs?boot=${++boots}`).then(() => (started = true))
  for (let waited = 0; !started && waited < 30_000; waited += 100) await advance(100)
  await advance(200)

  return {
    advance,
    lens,
    requests,
    exits,
    mic,
    page,
    shown: () => lens.at(-1),
    // The phone app hiding and showing the page (screen locked, app backgrounded), or the network returning.
    hidden: () => ((document.visibilityState = 'hidden'), listeners.visibilitychange()),
    visible: async () => ((document.visibilityState = 'visible'), listeners.visibilitychange(), await advance(0)),
    online: async () => (listeners.online(), await advance(0)),
    commits: () => requests.filter(r => r.path === '/commit'),
    send: async event => {
      handler(event)
      await advance(0)
    },
    shutdown: () => {
      Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout, setInterval: real.setInterval, clearInterval: real.clearInterval, fetch: real.fetch })
      Date.now = real.now
    },
  }
}
