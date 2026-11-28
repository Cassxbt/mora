import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { salon, serve, type Demo } from '../src/http.ts'
import type { Mora } from '../src/mora.ts'

const access = { deviceKey: 'device-key-for-tests', pairCode: '123456' }

async function withServer(run: (base: string) => Promise<void>, health?: () => Promise<unknown>, demo: Demo | null = null) {
  const mora = { status: () => ({ op: null, lens: 'READY', live: false }) } as unknown as Mora
  const server = serve(salon(mora, access), 0, null, Date.now, health, demo)
  await new Promise(r => server.once('listening', r))
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  } finally {
    server.close()
  }
}

test('health is public and carries no client data; everything else needs the device key', async () => {
  await withServer(
    async base => {
      const health = await fetch(`${base}/health`)
      assert.equal(health.status, 200)
      assert.deepEqual(await health.json(), { revision: 'abc1234', calendar: { ok: true, ms: 12 } })
      assert.equal((await fetch(`${base}/status`)).status, 401)
      assert.equal((await fetch(`${base}/status`, { headers: { 'X-Mora-Key': access.deviceKey } })).status, 200)
    },
    async () => ({ revision: 'abc1234', calendar: { ok: true, ms: 12 } }),
  )
})

test('pairing gives the key for the right code and locks out a guessing burst', async () => {
  await withServer(async base => {
    const pair = (code: string) => fetch(`${base}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) })
    assert.deepEqual(await (await pair('123456')).json(), { key: access.deviceKey })
    for (let i = 0; i < 4; i++) assert.equal((await pair('000000')).status, 401)
    assert.equal((await pair('123456')).status, 429)
  })
})

test('voice reports unavailable when no transcriber is configured', async () => {
  await withServer(async base => {
    const res = await fetch(`${base}/hear`, { method: 'POST', headers: { 'X-Mora-Key': access.deviceKey }, body: new Uint8Array(32_000) })
    assert.equal(res.status, 503)
  })
})

test('a judge sandbox opens per visitor, its key and code work like a device, and a burst is refused', async () => {
  const sandbox = { status: () => ({ op: null, lens: 'SANDBOX', live: false }) } as unknown as Mora
  const opened: string[] = []
  const demo: Demo = {
    open: profile => (opened.push(profile), { key: 'sandbox-key', code: '654321', startLink: 'https://t.me/Demo?start=x', profile }),
    mora: key => (key === 'sandbox-key' ? sandbox : null),
    keyForCode: code => (code === '654321' ? 'sandbox-key' : null),
    mayHear: () => true,
  }
  await withServer(
    async base => {
      const open = (body: unknown, ip = '203.0.113.7') =>
        fetch(`${base}/sandbox`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(body) })
      const first = await open({ profile: 'interview' })
      assert.equal(first.status, 200)
      assert.deepEqual(await first.json(), { key: 'sandbox-key', code: '654321', startLink: 'https://t.me/Demo?start=x', profile: 'interview' })
      assert.equal((await open({ profile: 'karaoke' })).status, 400)
      assert.equal((await open({ profile: 'constructor' })).status, 400, 'inherited names are not profiles')
      const status = await fetch(`${base}/status`, { headers: { 'X-Mora-Key': 'sandbox-key' } })
      assert.equal((await status.json()).lens, 'SANDBOX')
      const pair = await fetch(`${base}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: '654321' }) })
      assert.deepEqual(await pair.json(), { key: 'sandbox-key' })
      for (let i = 0; i < 19; i++) await open({ profile: 'studio' })
      assert.equal((await open({ profile: 'studio' })).status, 429)
      assert.equal((await open({ profile: 'studio' }, '198.51.100.9')).status, 200, 'another visitor is not affected')
      assert.equal((await open({ profile: 'studio' }, '10.0.0.1, 198.51.100.9')).status, 200, 'the proxy-appended address counts, not a forged first entry')
      assert.equal(opened.length, 22)
    },
    undefined,
    demo,
  )
})

test('without a demo bot the sandbox is unavailable, not broken', async () => {
  await withServer(async base => {
    assert.equal((await fetch(`${base}/sandbox`, { method: 'POST', body: '{"profile":"studio"}' })).status, 503)
  })
})

test('pairing attempts are limited per visitor, so one guesser cannot lock out another', async () => {
  await withServer(async base => {
    const pair = (code: string, ip: string) =>
      fetch(`${base}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify({ code }) })
    for (let i = 0; i < 5; i++) await pair('000000', '203.0.113.50')
    assert.equal((await pair('123456', '203.0.113.50')).status, 429)
    assert.equal((await pair('123456', '203.0.113.51')).status, 200)
  })
})

test('a delay or free-at time out of any sane range is refused, never shown as NaN', async () => {
  const seen: unknown[] = []
  const mora = { status: () => ({ op: null, lens: 'READY', live: false }), preview: async (_now: number, options: unknown) => (seen.push(options), { lens: 'OK' }) } as unknown as Mora
  const server = serve(salon(mora, access), 0, null, Date.now)
  await new Promise(r => server.once('listening', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const get = (query: string) => fetch(`${base}/preview?${query}`, { headers: { 'X-Mora-Key': access.deviceKey } })
  try {
    assert.equal((await get('late=999999999999999')).status, 400)
    assert.equal((await get('late=721')).status, 400)
    assert.equal((await get(`freeAt=${Date.now() + 4 * 86_400_000}`)).status, 400)
    assert.equal((await get('late=25')).status, 200)
    assert.equal(seen.length, 1)
  } finally {
    server.close()
  }
})
