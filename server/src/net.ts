// A request whose connection never opened cannot have reached the provider, so retrying it is
// safe for any method, including a write or a message send. Anything that may have arrived is
// never retried here; the executor reconciles those by reading the calendar instead.

const NEVER_CONNECTED = new Set(['ETIMEDOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT'])
const ATTEMPTS = 4

type SocketError = { code?: string; syscall?: string }

// A timeout or reset on a socket that was already sending may have delivered the request, so only
// failures during connect (or DNS) count. Node reports those with syscall 'connect' or 'getaddrinfo'.
export function neverConnected(error: unknown): boolean {
  const cause = (error as { cause?: SocketError & { errors?: SocketError[] } }).cause
  const failures = cause?.errors?.length ? cause.errors : cause ? [cause] : []
  return (
    failures.length > 0 &&
    failures.every(f => f.code === 'UND_ERR_CONNECT_TIMEOUT' || (NEVER_CONNECTED.has(f.code ?? '') && (f.syscall === 'connect' || f.syscall === 'getaddrinfo')))
  )
}

export async function fetchConnected(url: string, init: RequestInit, stop?: AbortSignal): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch(url, init)
    } catch (error) {
      if (attempt >= ATTEMPTS || !neverConnected(error) || stop?.aborted) throw error
      await new Promise(r => setTimeout(r, 500 * attempt))
    }
  }
}
