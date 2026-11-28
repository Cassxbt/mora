// Turns what the wearer said into a delay. A strict grammar, not a model: anything outside it is
// refused, so speech can only ever choose a time, never trigger an action on someone's booking.

// `exact`: the wearer said am or pm, or a 24-hour time, so the clock is taken at their word.
export type Heard = { late: number } | { freeAt: string; exact: boolean }

const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 }
const FILLER = new Set(['i', 'im', 'ill', 'be', 'will', 'should', 'probably', 'am', 'running', 'about', 'around', 'roughly', 'maybe', 'like', 'just', 'so', 'um', 'uh', 'and', 'late', 'behind', 'by', 'another', 'more', 'okay', 'ok', 'give', 'me', 'need', 'in', 'free', 'ready', 'done', 'finished'])
const MAX_LATE_MIN = 180

export function parseDelay(said: string): Heard | null {
  const lower = said.toLowerCase()
  // "Not free at 3", "minus twenty": a negation is never read as a time.
  if (/\bnot\b|\bminus\b|-\s*\d/.test(lower)) return null
  const text = numbersToDigits(
    lower
      .replace(/[’']/g, '')
      .replace(/-/g, ' ')
      .replace(/\b(\d{1,2}(?::\d{2})?)\s*(?:p\.?\s?m\.?)/g, '$1 pm')
      .replace(/\b(\d{1,2}(?::\d{2})?)\s*(?:a\.?\s?m\.?)/g, '$1 am')
      .replace(/[^a-z0-9: ]/g, ' ')
      .replace(/\b(?:an|a|one) hour and a half\b|\bhour and a half\b/g, '90 minutes')
      .replace(/\btwo and a half hours?\b/g, '150 minutes')
      .replace(/\bhalf (?:an )?hour\b/g, '30 minutes')
      .replace(/\b(?:a )?quarter (?:of an )?hour\b/g, '15 minutes')
      .replace(/\b(?:an|a) hour\b/g, '1 hour')
      .replace(/\b(\d+) ?m\b/g, '$1 minutes'),
  )
    .replace(/\bhalf past (\d{1,2})\b/g, '$1:30')
    .replace(/\bquarter past (\d{1,2})\b/g, '$1:15')
    .replace(/\bquarter to (\d{1,2})\b/g, (_, h: string) => `${Number(h) === 1 ? 12 : Number(h) - 1}:45`)
    .replace(/\b(\d{1,2}) (30|15|45)\b(?= (?:am|pm)|\s*$)/g, '$1:$2')

  // "at 4", "by 3:40", or a bare time with am or pm ("3:30 pm"). A bare "4:30" stays ambiguous.
  const clock =
    text.match(/\b(?:(?:free|ready|done|finished|finish) )?(?:at|by) (\d{1,2})(?::(\d{2}))?(?: (am|pm))?\s*$/) ??
    text.match(/(?:^|\s)(\d{1,2})(?::(\d{2}))? (am|pm)\s*$/)
  if (clock) {
    // Only filler may come before the time: "move Anna at 7" is not a delay.
    const before = text.slice(0, clock.index).split(/\s+/).filter(Boolean)
    return before.every(w => FILLER.has(w)) ? toClock(Number(clock[1]), Number(clock[2] ?? 0), clock[3]) : null
  }

  const words = text.split(/\s+/).filter(w => w && !FILLER.has(w))
  const minutes = toMinutes(words)
  return minutes !== null && minutes > 0 && minutes <= MAX_LATE_MIN ? { late: minutes } : null
}

// "1 hour 15", "90 minutes", "45": nothing else is accepted.
function toMinutes(words: string[]): number | null {
  const isNumber = (w?: string) => w !== undefined && /^\d+$/.test(w)
  const isMinutes = (w?: string) => w === 'minutes' || w === 'minute' || w === 'min' || w === 'mins'
  const isHours = (w?: string) => w === 'hour' || w === 'hours'
  let i = 0
  let total = 0
  if (isNumber(words[i]) && isHours(words[i + 1])) {
    total = Number(words[i]) * 60
    i += 2
  }
  if (isNumber(words[i])) {
    total += Number(words[i])
    i += isMinutes(words[i + 1]) ? 2 : 1
  }
  return i > 0 && i === words.length ? total : null
}

// Salon hours: a bare 1 to 7 means the afternoon; "am" and "pm" are taken at their word.
// A morning hour that has already passed is resolved against the clock by the caller.
function toClock(hour: number, minute: number, meridiem?: string): Heard | null {
  if (hour < 1 || hour > 23 || minute > 59 || (meridiem && hour > 12)) return null
  const h = meridiem === 'pm' && hour < 12 ? hour + 12 : meridiem === 'am' && hour === 12 ? 0 : !meridiem && hour <= 7 ? hour + 12 : hour
  return { freeAt: `${String(h).padStart(2, '0')}:${String(minute).padStart(2, '0')}`, exact: meridiem !== undefined || hour > 12 }
}

// "forty five" -> "45", "ten" -> "10"; digits pass through.
function numbersToDigits(text: string): string {
  const out: string[] = []
  let tens = false
  for (const word of text.split(/\s+/)) {
    const unit = UNITS.indexOf(word)
    if (tens && unit > 0 && unit < 10) {
      out[out.length - 1] = String(Number(out.at(-1)) + unit)
      tens = false
      continue
    }
    tens = word in TENS
    out.push(tens ? String(TENS[word]) : unit >= 0 ? String(unit) : word)
  }
  return out.join(' ')
}

export interface Transcriber {
  transcribe(pcm: Buffer): Promise<string>
}

const SAMPLE_RATE = 16_000
const TRANSCRIBE_TIMEOUT_MS = 10_000
// Speech is present when some 0.3 s stretch is louder than a quiet room. The whole clip is not
// averaged: a short phrase inside a long hold would be diluted by the silence around it.
const WINDOW_BYTES = SAMPLE_RATE * 2 * 0.3
const MIN_SPEECH_LEVEL = 250

export function sounds(pcm: Buffer): boolean {
  if (pcm.length < WINDOW_BYTES) return false
  const samples = Math.floor(pcm.length / 2)
  const window = WINDOW_BYTES / 2
  let sum = 0
  for (let i = 0; i < samples; i++) {
    sum += Math.abs(pcm.readInt16LE(i * 2))
    if (i >= window) sum -= Math.abs(pcm.readInt16LE((i - window) * 2))
    if (i >= window - 1 && sum / window >= MIN_SPEECH_LEVEL) return true
  }
  return false
}

// The glasses stream raw 16 kHz mono PCM. Audio is sent once, never stored, and only the parsed
// delay survives. The prompt is vocabulary only: if Whisper echoes it on noise, it cannot parse.
export class OpenAITranscriber implements Transcriber {
  readonly #key: string

  constructor(key: string) {
    this.#key = key
  }

  async transcribe(pcm: Buffer): Promise<string> {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(wav(pcm))], { type: 'audio/wav' }), 'delay.wav')
    form.append('model', 'whisper-1')
    form.append('language', 'en')
    form.append('response_format', 'text')
    form.append('prompt', 'minutes, hour, half, quarter, running late, free')
    const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.#key}` },
      body: form,
      signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`transcription ${res.status}`)
    return (await res.text()).trim()
  }
}

function wav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(SAMPLE_RATE, 24)
  header.writeUInt32LE(SAMPLE_RATE * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  // RIFF chunks are word-aligned: an odd-length payload carries one pad byte.
  return Buffer.concat(pcm.length % 2 ? [header, pcm, Buffer.alloc(1)] : [header, pcm])
}
