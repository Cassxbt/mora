# Mora

**One tap on Even G2 when you're running late. Only the clients your delay actually reaches move, each one answers on Telegram, and the lens shows you only who still needs you.**

> Running late shouldn't cost you your day.

| | |
|---|---|
| **Tracks** | 04 AI Assistants & Work (Google Calendar) · 01 Messaging & News (Telegram) · Best Telegram integration |
| **Runs on** | Even G2 via the Even Hub SDK (verified in the official simulator 0.9.5) · real Google Calendar · real Telegram |
| **Proof** | 77 automated tests · 30/30 hand-labelled salon days · live runs below, every screen captured from them |
| **Team** | cassxbt |

---

## The problem

A stylist is braiding. The client in the chair will run twenty minutes over, and every booking after her is now wrong.

Fixing it today means putting the comb down, picking up a phone and rebooking people one message at a time. Two things make that worse than it sounds:

- **The delay doesn't reach everyone.** A gap in the afternoon absorbs it. Messaging all of today's clients worries people whose time never changes.
- **The stylist can't look at a phone.** Their hands are in someone's hair.

## What Mora does

The stylist says *"twenty minutes"* to the glasses, or swipes, or picks "Running 20 late" from the menu. Then:

<table>
<tr>
<td><img src="docs/evidence/lens-1-preview.png" width="290" alt="Lens: FREE AT 16:00, Anna in chair. Move 2, spare 1. 15:40 > 16:00 Ben. 16:10 > 16:30 Chloe."></td>
<td><img src="docs/evidence/lens-2-countdown.png" width="290" alt="Lens: Sending to 2 in 3s. Tap to stop."></td>
<td><img src="docs/evidence/lens-4-client-picked.png" width="290" alt="Lens: Chloe picked 18:15 instead. Nothing else needs you."></td>
</tr>
<tr>
<td><b>1. Preview.</b> Only Ben and Chloe are reached. Dan, after a gap, is spared and never messaged.</td>
<td><b>2. One tap, then 3 seconds to stop.</b> Nothing is sent until the countdown ends.</td>
<td><b>3. Only exceptions stay on the lens.</b> Chloe asked for another time and picked a new one on Telegram.</td>
</tr>
</table>

On the client's phone, each affected client gets their new time with **That works** / **Need another time**. "Need another time" offers three real free slots from the stylist's calendar; the client taps one and the booking moves, through the same guarded write as the stylist's change.

<img src="docs/evidence/telegram-client.png" width="360" alt="Telegram: Sam is running about 20 min late. Your 15:40 appointment is now 16:00 to 16:30. Confirmed. Booked. Your appointment with Sam is now Today 18:15 to 18:45.">

## Success and refusal, on the same lens

All captured on 25 Nov 2026 from live runs: the Even Hub simulator, a real Google Calendar and real Telegram accounts.

| Run | What happened | Lens |
|---|---|---|
| Delay reaches two of three clients | Ben 15:40→16:00 and Chloe 16:10→16:30 moved in Google Calendar. Dan, after a gap, was untouched and got no message. Ben tapped "That works" | [preview](docs/evidence/lens-1-preview.png) · [moved](docs/evidence/lens-3-moved.png) |
| A client declines and picks a new time | Chloe tapped "Need another time", was offered Today 17:00 / Today 18:15 / Tomorrow 09:00 from the free time in the calendar, and picked 18:15. Her message now reads "Booked. Your appointment with Sam is now Today 18:15–18:45." | [lens](docs/evidence/lens-4-client-picked.png) |
| **Refused: past closing** | Free at 18:40 would push Ben past 19:00. Nothing is written or sent | [lens](docs/evidence/lens-5-refused-closing.png) |
| **Refused: crash mid-change** | The process was killed after the first of three writes (`npm run drill:interrupt`). On restart Mora read the calendar, put Ben back, told nobody, and reopened the lens to say so | [lens](docs/evidence/lens-6-interrupted.png) |
| Voice | Holding the temple and saying "twenty five minutes" to the simulator's microphone became *free at 18:50 (Anna's 18:25 end + 25) · move 2 · spare 1*. This run was captured late in the evening, so closing was set to 22:00 (`MORA_CLOSING`); at the default 19:00 the same plan is refused. Speech only sets the preview; a tap still sends | [listening](docs/evidence/lens-7-listening.png) · [heard](docs/evidence/lens-8-heard.png) |

## Verify it in 60 seconds

```bash
npm ci && npm ci --prefix glasses
npm run typecheck     # server and glasses, strict TypeScript
npm test              # 64 server + 13 glasses tests, no network needed
npm run eval          # 30 labelled salon days vs. "push everyone back"
```

`npm run eval` prints this table, recomputed from `eval/days.ts`:

| | Mora | Push everyone back |
|---|---:|---:|
| Days matching the labelled answer | **30/30** | n/a |
| Clients messaged | 33 | 56 |
| Messaged though the delay never reached them | **0** | 14 |
| Pushed past closing time | **0** | 3 |
| Moved on top of a fixed block (school run, lunch) | **0** | 2 |

The labels were written by the team. Add your own cases to `eval/days.ts` and the table is recomputed.

## Five gates between a tap and a client's phone

A client hears about a new time only if the change passes every gate.

1. **Reach.** The planner moves a booking only if the delay actually reaches it, keeps each service length, and refuses past closing time or into a fixed block (`server/src/planner.ts`).
2. **Read.** The lens shows who moves, by name and new time (the first four, then a count). A tap arms a 3-second countdown that a second tap, opening the menu or leaving the app cancels. Motion data, exit reasons and unknown events can never send (`glasses/src/main.ts`).
3. **Bind.** The tap carries the id of the plan on the lens. If anything changed since, the server returns the fresh preview and writes nothing (`server/src/mora.ts`).
4. **Write.** Each booking is journaled before it is written, then written with Google's `If-Match` and `sendUpdates=none`. A conflict rolls back what already moved. An undo that fails is reported as *needs you*, never as undone. A lost response is reconciled by reading the calendar, never guessed (`server/src/executor.ts`, `server/src/journal.ts`).
5. **Confirm.** Every booking is read back from the calendar, and its new time checked clear of anything booked meanwhile, before any client is told. If something landed there, the change is undone and nobody is told. A reply is bound to one booking, one change and one chat, so a forwarded button does nothing (`server/src/telegram.ts`).

## Why each sponsor is load-bearing

| Without… | …there is no |
|---|---|
| **Even G2 + Even Hub SDK** | hands-free moment. Mora's job is the one action a stylist can take mid-braid: glance, say or swipe, tap. It uses the lens, temple touch input, hold-to-talk on the G2 microphones, and the contextual menu ("Say how late", "Running 20 late", "Someone else in chair") |
| **Telegram Bot API** | client side. Notices, bound replies, clients rescheduling themselves into free slots, self-booking from a QR code, `/stop`. A decline becomes a new booking without the stylist touching a phone |
| **Google Calendar API** | source of truth. Mora never keeps its own schedule. It reads the calendar, writes conditionally and silently, and verifies every write |

Voice is optional. When it is on, OpenAI Whisper transcribes what the glasses' microphones hear while the stylist holds the temple, or for 4 seconds after they pick "Say how late". Mora keeps no audio, and silence is never sent. A strict grammar, not a model, turns them into a time, so speech can only ever pick the preview. No AI reads or writes clients' messages.

## Architecture

```mermaid
flowchart LR
  subgraph G2["Even G2 · Even Hub SDK"]
    lens["Lens: one card"]
    input["Temple touch<br/>hold-to-talk"]
  end
  subgraph Server["Mora server (Node 22, zero runtime deps)"]
    planner["Planner<br/>who the delay reaches"]
    exec["Executor<br/>serial · journaled · reconciling"]
    journal[("SQLite journal")]
    desk["Front desk<br/>offers · picks · self-booking"]
    voice["Voice grammar"]
  end
  cal[("Google Calendar")]
  tg["Telegram Bot API"]
  stt["OpenAI Whisper"]
  client["Client's phone"]

  input -- "speech / swipe / tap" --> Server
  voice -. "audio once, not kept by Mora" .-> stt
  planner --> exec
  exec -- "If-Match · sendUpdates=none · read-back" --> cal
  exec --> journal
  exec -- "notice after every write is verified" --> tg
  tg <--> client
  client -- "That works / Need another time / pick a slot / book" --> desk
  desk --> exec
  Server -- "preview · exceptions only" --> lens
```

## What is real, and what is not yet

| | Status |
|---|---|
| Google Calendar reads and conditional writes | **Real**, live account |
| Telegram notices, replies and slot picking | **Real**, live bot, with a friend playing a client on their own iPhone |
| Self-booking (`/book`, QR) and `/stop` | Built and covered by tests against a simulated Telegram; not yet exercised live |
| Voice transcription | **Real**, OpenAI `whisper-1` |
| Glasses app | **Real** Even Hub app, verified in the official simulator 0.9.5. **Not yet run on physical G2 hardware** |
| Hosting | Runs on the developer's machine today. A hosted HTTPS deployment is next |
| Users | Rehearsed with friends playing clients. Not yet with a working stylist's real day |

Privacy design, data stored and data flows: [`docs/PRIVACY.md`](docs/PRIVACY.md).

## Run it yourself

You need Node 22.13+, a Google Cloud OAuth client (Desktop type, Calendar API enabled) saved as `.keys/google_client.json`, and a Telegram bot token in `.keys/telegram_token`. An OpenAI key in `.keys/openai_key` turns voice on; without it, swipes and menu presets still work. `.keys/` is git-ignored.

The salon defaults are UTC+1, open 09:00–19:00, 45-minute services. [`.env.example`](.env.example) lists every setting.

```bash
npm run connect:google                 # once: sign in as the stylist, saves .keys/google_token.json
npm run server                         # prints a 6-digit pairing code
npm run seed                           # optional: a test day with client links
npm run dev --prefix glasses           # the glasses app
npx --prefix glasses evenhub-simulator "http://localhost:5173/?pair=<code>"
```

## Project layout

```
server/src   planner · executor · journal · front desk · Google · Telegram · voice · HTTP
server/test  64 tests: planner invariants, fault injection, client flows, voice grammar, network retry
glasses/     Even Hub app (Vite + SDK) and 13 tests that drive the real bundle on a virtual clock
eval/        30 labelled salon days and the comparison above
scripts/     connect Google · seed a test day · live crash drill
docs/        privacy design · captured evidence
```

---

Built during **Heads Up: Even Realities Hackathon** (Even Realities × TVM Ventures × Daos Hub), 23–29 Nov 2026. Everything in this repository was written during the event. Only open-source tooling existed before Nov 23: the Even Hub SDK and simulator, TypeScript, Vite and esbuild. MIT licence.
