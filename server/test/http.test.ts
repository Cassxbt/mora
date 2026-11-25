import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { serve } from '../src/http.ts'
import type { Mora } from '../src/mora.ts'

const access = { deviceKey: 'device-key-for-tests', pairCode: '123456' }

async function withServer(run: (base: string) => Promise<void>, health?: () => Promise<unknown>) {
  const mora = { status: () => ({ op: null, lens: 'READY', live: false }) } as unknown as Mora
  const server = serve(mora, 0, access, null, Date.now, health)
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
