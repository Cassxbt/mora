// The words Mora uses for the person you are with and the thing that moves. The planner, the
// gates and the messages' structure are the same for every profile; only the vocabulary changes.
export type Profile = {
  // Who the wearer is with right now, as the lens header names them.
  withNow: (name: string) => string
  confirm: (name: string) => string
  // What a client holds: "Your 11:00 appointment is now 11:20".
  visit: string
}

export const PROFILES = {
  studio: { withNow: n => `${n} in chair`, confirm: n => `Tap if ${n} is in the chair`, visit: 'appointment' },
  interview: { withNow: n => `With ${n}`, confirm: n => `Tap if you're with ${n}`, visit: 'interview' },
  calls: { withNow: n => `On a call with ${n}`, confirm: n => `Tap if you're with ${n}`, visit: 'call' },
} satisfies Record<string, Profile>

export type ProfileName = keyof typeof PROFILES

export function profileNamed(name: string): Profile {
  if (!Object.hasOwn(PROFILES, name)) throw new Error(`Unknown profile "${name}": use ${Object.keys(PROFILES).join(', ')}`)
  return PROFILES[name as ProfileName]
}
