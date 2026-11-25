// One salon, one fixed UTC offset. Times are epoch milliseconds.

export const DAY_MS = 86_400_000

export function localMidnight(t: number, offsetMin: number): number {
  const offset = offsetMin * 60_000
  return Math.floor((t + offset) / DAY_MS) * DAY_MS - offset
}

// "19:00" on the local day that starts at `midnight`.
export function atClock(midnight: number, hhmm: string): number {
  const [hh, mm] = hhmm.split(':').map(Number)
  return midnight + (hh * 60 + mm) * 60_000
}
