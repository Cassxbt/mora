import { test } from 'node:test'
import assert from 'node:assert/strict'
import { neverConnected } from '../src/net.ts'

const failed = (cause: unknown) => Object.assign(new TypeError('fetch failed'), { cause })

test('only failures before the request left are safe to retry', () => {
  assert.equal(neverConnected(failed({ code: 'ETIMEDOUT', syscall: 'connect' })), true)
  assert.equal(neverConnected(failed({ code: 'ENOTFOUND', syscall: 'getaddrinfo' })), true)
  assert.equal(neverConnected(failed({ errors: [{ code: 'ETIMEDOUT', syscall: 'connect' }, { code: 'EHOSTUNREACH', syscall: 'connect' }] })), true)
  assert.equal(neverConnected(failed({ code: 'UND_ERR_CONNECT_TIMEOUT' })), true)
})

test('a timeout or reset on a socket that was already sending is never retried', () => {
  assert.equal(neverConnected(failed({ code: 'ETIMEDOUT', syscall: 'read' })), false)
  assert.equal(neverConnected(failed({ code: 'ECONNRESET', syscall: 'read' })), false)
  assert.equal(neverConnected(failed({ code: 'UND_ERR_SOCKET' })), false)
  assert.equal(neverConnected(new Error('aborted')), false)
})
