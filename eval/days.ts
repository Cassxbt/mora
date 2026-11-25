// Labelled salon days. Each case is written by hand with the outcome a careful human scheduler
// would choose: who must move and to when, who is spared, or why nothing can be sent.
//   "name HH:MM-HH:MM"   a client booking Mora may move
//   "#name HH:MM-HH:MM"  a fixed block (lunch, school run, someone else's booking)
//   chair: who is in the chair; free: when the stylist is actually free.
//   now: the wall clock, when it is not the chair's scheduled end (a long overrun).

export type Case = {
  name: string
  day: string[]
  chair: string | null
  free: string
  now?: string
  closing?: string
  bufferMin?: number
  expect: { move: Record<string, string>; spare: string[] } | { refuse: 'closing' | 'fixed'; by: string }
}

export const days: Case[] = [
  {
    name: 'long overrun: Ben waited through his whole slot',
    day: ['anna 10:00-10:30', 'ben 10:30-10:45', 'chloe 10:45-11:15', 'dan 12:00-12:30'],
    chair: 'anna', now: '10:50', free: '11:00',
    expect: { move: { ben: '11:00', chloe: '11:15' }, spare: ['dan'] },
  },
  {
    name: 'long overrun, but Ben was seen first and is in the chair',
    day: ['anna 10:00-10:30', 'ben 10:30-10:45', 'chloe 10:45-11:15', 'dan 12:00-12:30'],
    chair: 'ben', now: '10:50', free: '11:00',
    expect: { move: { chloe: '11:00' }, spare: ['dan'] },
  },
  {
    name: 'gap absorbs the whole delay',
    day: ['anna 10:00-11:00', 'ben 11:30-12:00', 'chloe 12:30-13:00'],
    chair: 'anna', free: '11:20',
    expect: { move: {}, spare: ['ben', 'chloe'] },
  },
  {
    name: 'next client moves, gap protects the rest',
    day: ['anna 10:00-11:00', 'ben 11:00-11:30', 'chloe 12:00-12:30', 'dan 13:00-14:00'],
    chair: 'anna', free: '11:20',
    expect: { move: { ben: '11:20' }, spare: ['chloe', 'dan'] },
  },
  {
    name: 'back-to-back cascade until a gap',
    day: ['anna 10:00-11:00', 'ben 11:00-11:30', 'chloe 11:30-12:00', 'dan 12:30-13:00'],
    chair: 'anna', free: '11:20',
    expect: { move: { ben: '11:20', chloe: '11:50' }, spare: ['dan'] },
  },
  {
    name: 'long braids overrun reaches three clients',
    day: ['anna 08:00-11:00', 'ben 11:00-11:45', 'chloe 11:45-12:30', 'dan 12:30-13:15', 'eve 15:00-16:00'],
    chair: 'anna', free: '12:00',
    expect: { move: { ben: '12:00', chloe: '12:45', dan: '13:30' }, spare: ['eve'] },
  },
  {
    name: 'delay exactly fills the gap',
    day: ['anna 10:00-11:00', 'ben 11:30-12:00'],
    chair: 'anna', free: '11:30',
    expect: { move: {}, spare: ['ben'] },
  },
  {
    name: 'one minute past the gap',
    day: ['anna 10:00-11:00', 'ben 11:30-12:00', 'chloe 12:00-12:30'],
    chair: 'anna', free: '11:31',
    expect: { move: { ben: '11:31', chloe: '12:01' }, spare: [] },
  },
  {
    name: 'on time: nobody moves',
    day: ['anna 10:00-11:00', 'ben 11:00-11:30'],
    chair: 'anna', free: '11:00',
    expect: { move: {}, spare: ['ben'] },
  },
  {
    name: 'finished early: nobody is pulled forward',
    day: ['anna 10:00-11:00', 'ben 11:00-11:30'],
    chair: 'anna', free: '10:45',
    expect: { move: {}, spare: ['ben'] },
  },
  {
    name: 'closing time stops the plan',
    day: ['anna 17:00-18:00', 'ben 18:00-18:45'],
    chair: 'anna', free: '18:30',
    expect: { refuse: 'closing', by: 'ben' },
  },
  {
    name: 'last client ends exactly at closing',
    day: ['anna 17:00-18:00', 'ben 18:00-18:45'],
    chair: 'anna', free: '18:15',
    expect: { move: { ben: '18:15' }, spare: [] },
  },
  {
    name: 'closing reached deep in the cascade',
    day: ['anna 16:00-17:00', 'ben 17:00-17:30', 'chloe 17:30-18:00', 'dan 18:00-18:50'],
    chair: 'anna', free: '17:20',
    expect: { refuse: 'closing', by: 'dan' },
  },
  {
    name: 'fixed school run blocks the cascade',
    day: ['anna 13:00-14:00', 'ben 14:00-14:30', '#school-run 14:30-15:00'],
    chair: 'anna', free: '14:15',
    expect: { refuse: 'fixed', by: 'school-run' },
  },
  {
    name: 'fixed lunch after a gap is never reached',
    day: ['anna 11:00-12:00', 'ben 12:00-12:30', '#lunch 13:30-14:00', 'chloe 14:00-15:00'],
    chair: 'anna', free: '12:10',
    expect: { move: { ben: '12:10' }, spare: ['lunch', 'chloe'] },
  },
  {
    name: 'cleanup buffer between moved clients',
    day: ['anna 10:00-11:00', 'ben 11:00-11:30', 'chloe 11:40-12:10', 'dan 13:00-13:30'],
    chair: 'anna', free: '11:20', bufferMin: 10,
    expect: { move: { ben: '11:20', chloe: '12:00' }, spare: ['dan'] },
  },
  {
    name: 'buffer pushes into the next booking',
    day: ['anna 10:00-11:00', 'ben 11:00-11:30', 'chloe 11:30-12:00'],
    chair: 'anna', free: '11:05', bufferMin: 10,
    expect: { move: { ben: '11:05', chloe: '11:45' }, spare: [] },
  },
  {
    name: 'nobody in the chair, stylist late to open',
    day: ['ben 09:00-09:30', 'chloe 09:30-10:00', 'dan 11:00-12:00'],
    chair: null, free: '09:20',
    expect: { move: { ben: '09:20', chloe: '09:50' }, spare: ['dan'] },
  },
  {
    name: 'nobody in the chair, gap before first client',
    day: ['ben 11:00-11:30'],
    chair: null, free: '10:50',
    expect: { move: {}, spare: ['ben'] },
  },
  {
    name: 'different service lengths are kept',
    day: ['anna 10:00-11:00', 'ben 11:00-11:15', 'chloe 11:15-13:15', 'dan 13:15-13:45'],
    chair: 'anna', free: '11:30',
    expect: { move: { ben: '11:30', chloe: '11:45', dan: '13:45' }, spare: [] },
  },
  {
    name: 'big delay with a long afternoon gap',
    day: ['anna 09:00-10:00', 'ben 10:00-11:00', 'chloe 11:00-12:00', 'dan 16:00-17:00'],
    chair: 'anna', free: '11:00',
    expect: { move: { ben: '11:00', chloe: '12:00' }, spare: ['dan'] },
  },
  {
    name: 'fixed block already passed is irrelevant',
    day: ['#gym 07:00-08:00', 'anna 10:00-11:00', 'ben 11:00-11:30'],
    chair: 'anna', free: '11:10',
    expect: { move: { ben: '11:10' }, spare: [] },
  },
  {
    name: 'two fixed blocks, the cascade ends before both',
    day: ['anna 10:00-11:00', 'ben 11:00-11:30', '#call 12:00-12:15', '#lunch 13:00-13:45'],
    chair: 'anna', free: '11:10',
    expect: { move: { ben: '11:10' }, spare: ['call', 'lunch'] },
  },
  {
    name: 'cascade ends exactly at a fixed block',
    day: ['anna 10:00-11:00', 'ben 11:00-11:30', '#call 11:45-12:00'],
    chair: 'anna', free: '11:15',
    expect: { move: { ben: '11:15' }, spare: ['call'] },
  },
  {
    name: 'cascade overlaps a fixed block by a minute',
    day: ['anna 10:00-11:00', 'ben 11:00-11:30', '#call 11:45-12:00'],
    chair: 'anna', free: '11:16',
    expect: { refuse: 'fixed', by: 'call' },
  },
  {
    name: 'late in the day, everything still fits',
    day: ['anna 16:00-17:00', 'ben 17:00-17:30', 'chloe 17:30-18:00'],
    chair: 'anna', free: '17:30',
    expect: { move: { ben: '17:30', chloe: '18:00' }, spare: [] },
  },
  {
    name: 'late in the day, the last client cannot fit',
    day: ['anna 16:00-17:00', 'ben 17:00-17:30', 'chloe 17:30-18:35'],
    chair: 'anna', free: '17:30',
    expect: { refuse: 'closing', by: 'chloe' },
  },
  {
    name: 'short services stack tightly',
    day: ['anna 10:00-10:20', 'ben 10:20-10:40', 'chloe 10:40-11:00', 'dan 11:00-11:20', 'eve 11:40-12:00'],
    chair: 'anna', free: '10:30',
    expect: { move: { ben: '10:30', chloe: '10:50', dan: '11:10' }, spare: ['eve'] },
  },
  {
    name: 'wearer says the other client is in the chair',
    day: ['anna 10:00-11:00', 'ben 11:00-11:30', 'chloe 11:30-12:00', 'dan 13:00-13:30'],
    chair: 'ben', free: '11:45',
    expect: { move: { chloe: '11:45' }, spare: ['dan'] },
  },
  {
    name: 'single client day',
    day: ['anna 10:00-11:00', 'ben 14:00-15:00'],
    chair: 'anna', free: '12:00',
    expect: { move: {}, spare: ['ben'] },
  },
  {
    name: 'every remaining client reached',
    day: ['anna 10:00-11:00', 'ben 11:00-12:00', 'chloe 12:00-13:00', 'dan 13:00-14:00'],
    chair: 'anna', free: '11:30',
    expect: { move: { ben: '11:30', chloe: '12:30', dan: '13:30' }, spare: [] },
  },
  {
    name: 'fixed block first in line',
    day: ['anna 10:00-11:00', '#pickup 11:00-11:20', 'ben 11:20-12:00'],
    chair: 'anna', free: '11:10',
    expect: { refuse: 'fixed', by: 'pickup' },
  },
]
