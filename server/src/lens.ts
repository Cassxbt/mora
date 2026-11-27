// Everything the wearer reads, as plain lines for a 576x288 monochrome lens.
// ASCII only: the glasses font is not guaranteed to carry symbols.
import type { Item, Operation } from './journal.ts'
import type { Appointment, Plan } from './planner.ts'
import { PROFILES, type Profile } from './profile.ts'
import { localMidnight } from './time.ts'

// Calendar titles are free text: keep them short and printable on the lens.
const printable = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

// About ten lines fit on the lens; a longer screen is cut off at the bottom, where the action is.
const LENS_LINES = 10
const NAMED_MOVES = 6

// Names as many as fit in `room` lines; past that, the last line counts the rest.
function capped(lines: string[], room: number): string[] {
  return lines.length <= room ? lines : [...lines.slice(0, room - 1), `+${lines.length - room + 1} more`]
}

export function name(label: string): string {
  return (printable(label) || 'Client').slice(0, 14).trim()
}

export function clock(t: number, offsetMin: number): string {
  const d = new Date(t + offsetMin * 60_000)
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
}

// `ask`: more than one client could be the one the wearer is with. The name becomes a question; a
// tap confirms it and "With someone else" changes it, and only then can the plan be sent.
export function previewLens(
  plan: Plan,
  chair: Appointment | undefined,
  ask: boolean,
  isClient: (id: string) => boolean,
  offsetMin: number,
  closing: string,
  profile: Profile = PROFILES.studio,
): string {
  const at = (t: number) => clock(t, offsetMin)
  const head = `FREE AT ${at(plan.readyAt)}${chair ? `   ${profile.withNow(name(chair.label))}${ask ? '?' : ''}` : ''}`
  if (plan.kind === 'refused') {
    const why =
      plan.reason === 'closing'
        ? `CLOSING ${closing}: ${name(plan.blockedBy.label)} won't fit`
        : `${name(plan.blockedBy.label)} ${at(plan.blockedBy.start)} is fixed`
    return [head, '', why, 'Nothing will be sent', '', 'Scroll to change time'].join('\n')
  }
  if (plan.moves.length === 0) return [head, '', 'On time. Nobody moves.', '', 'Scroll to change time'].join('\n')
  // Times lead each line: the lens font is proportional, so names cannot be padded into a column.
  const lines = capped(
    plan.moves.map(m => `${at(m.from.start)} > ${at(m.to.start)}  ${name(m.label)}`),
    NAMED_MOVES,
  )
  const action = ask && chair ? profile.confirm(name(chair.label)) : 'Tap to send   Scroll to adjust'
  // The gap above the action goes first when six names need the room.
  const gap = lines.length > 4 ? [] : ['']
  return [head, `Move ${plan.moves.length} - spare ${plan.spared.filter(isClient).length}`, '', ...lines, ...gap, action].join('\n')
}

// The message an affected client receives. The judge site renders this same function.
export function noticeText(
  stylist: string,
  from: number,
  to: { start: number; end: number },
  offsetMin: number,
  profile: Profile = PROFILES.studio,
): string {
  const at = (t: number) => clock(t, offsetMin)
  const late = Math.round((to.start - from) / 60_000)
  return `${stylist} is running about ${late} min late.\nYour ${at(from)} ${profile.visit} is now ${at(to.start)}–${at(to.end)}.`
}

// The confirmation a client sees after picking a new time. `when` is "Today 18:15" or "Tomorrow 09:00".
export function bookedText(stylist: string, when: string, end: number, offsetMin: number, profile: Profile = PROFILES.studio): string {
  return `Booked. Your ${profile.visit} with ${stylist} is now ${when}–${clock(end, offsetMin)}.`
}

// After a tap the lens shows only what still needs the wearer, including earlier changes today.
export function statusLens(op: Operation | null, earlier: Item[], offsetMin: number): string {
  const lines = op ? current(op, offsetMin) : ['Mora is ready.', '', 'Scroll when you are running late.']
  const open = earlier.flatMap(exception)
  const waiting = earlier.length - open.length
  if (open.length || waiting) {
    const full = ['', 'Earlier today:', ...open, ...(waiting ? [`${waiting} not answered yet`] : [])]
    const counts = [open.length ? `${open.length} need you` : '', waiting ? `${waiting} not answered` : ''].filter(Boolean).join(', ')
    lines.push(...(lines.length + full.length <= LENS_LINES ? full : ['', `Earlier today: ${counts}`]))
  } else if (op?.origin === 'client' && op.state === 'applied') {
    lines.push('', 'Nothing else needs you')
  }
  return lines.join('\n')
}

function current(op: Operation, offsetMin: number): string[] {
  if (op.state === 'aborted') return [`? ${printable(op.note ?? 'Stopped')}`, 'Nothing moved. Nothing sent.', '', 'Tap to plan again']
  if (op.state === 'needs_repair') {
    const stuck = capped(op.items.filter(i => i.calendar === 'needs_repair').map(i => `${name(i.label)}: check calendar`), 5)
    const restored = op.items.some(i => i.calendar === 'rolled_back')
    return ['! NEEDS YOU', printable(op.note ?? ''), '', ...stuck, ...(restored ? ['Others are back as they were'] : [])]
  }
  if (op.origin === 'client' && op.state === 'applied') {
    const [item] = op.items
    const tomorrow = localMidnight(item.toStart, offsetMin) > localMidnight(op.createdAt, offsetMin)
    return [`${name(item.label)} picked ${tomorrow ? 'tomorrow ' : ''}${clock(item.toStart, offsetMin)} instead`]
  }
  if (op.state === 'applying') {
    const done = `${op.items.filter(i => i.calendar === 'written').length}/${op.items.length} moved`
    return op.note ? ['! Calendar not answering', printable(op.note), '', done] : ['Moving...', done]
  }
  const accepted = op.items.filter(i => i.reply === 'accepted').length
  const exceptions = op.items.flatMap(exception)
  const waiting = op.items.length - accepted - exceptions.length
  const lines = [`Moved ${op.items.length}. ${accepted} confirmed.`]
  if (waiting > 0) lines.push(`${waiting} not answered yet`)
  lines.push('', ...(exceptions.length ? capped(exceptions, 5) : ['Nothing needs you']))
  return lines
}

function exception(i: Item): string[] {
  if (i.reply === 'declined') return [`${name(i.label)}: choosing another time`]
  if (i.reply === 'call') return [`${name(i.label)}: no time works, follow up`]
  if (i.reply === 'accepted') return []
  if (i.notice === 'unreachable') return [`${name(i.label)}: no Telegram, call`]
  if (i.notice === 'too_late') return [`${name(i.label)}: starting now, tell them`]
  if (i.notice === 'sending') return [`${name(i.label)}: delivery unsure`]
  return []
}
