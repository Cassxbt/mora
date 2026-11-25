# Mora

[![CI](https://github.com/Cassxbt/mora/actions/workflows/ci.yml/badge.svg)](https://github.com/Cassxbt/mora/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Tests](https://img.shields.io/badge/tests-104%20passing-10b981)
![Eval](https://img.shields.io/badge/labelled%20days-32%2F32-10b981)
![Even G2](https://img.shields.io/badge/Even%20G2-Even%20Hub%20SDK%200.0.16-111111)
![Google Calendar](https://img.shields.io/badge/Google%20Calendar-API-4285F4)
![Telegram](https://img.shields.io/badge/Telegram-Bot%20API-26A5E4)
[![Live](https://img.shields.io/badge/live-35--176--108--9.sslip.io-0c0e0d)](https://35-176-108-9.sslip.io)

**One tap on Even G2 when you're running late.** Only the clients your delay actually reaches move in Google Calendar, each one answers on Telegram, and the lens shows you only who still needs you.

> Running late shouldn't cost you your day.

[Try it](#try-it) · [The problem](#the-problem) · [What Mora does](#what-mora-does) · [Five gates](#five-gates-between-a-tap-and-a-clients-phone) · [Claims you can check](#claims-you-can-check) · [Remove a sponsor](#remove-a-sponsor-and-mora-stops) · [Architecture](#architecture) · [Run it](#run-it-yourself) · [Limits](#what-is-real-and-what-is-not-yet)

## Try it

| | |
|---|---|
| **Site** with a live demo that runs Mora's real planner in your browser | [35-176-108-9.sslip.io](https://35-176-108-9.sslip.io) |
| **Proof page**: live checks against the running server, and the evaluation recomputed in your browser | [35-176-108-9.sslip.io/proof](https://35-176-108-9.sslip.io/proof) |
| **Be a client**: book yourself into the demo salon on Telegram | [@MoraSalonBot](https://t.me/MoraSalonBot?start=book) |
| **Be the stylist**: the glasses app in the official Even Hub simulator, against the hosted server (pairing code `554773`, for the demo salon only) | `npm i @evenrealities/evenhub-simulator@0.9.5 && node node_modules/@evenrealities/evenhub-simulator/bin/index.js "https://35-176-108-9.sslip.io/lens/?pair=554773"` |
| **Demo salon** | Stylist Sam, open around the clock so judges in any time zone can try it (a real salon keeps its own hours; the closing-time refusal is shown below) |
| **Tracks** | 04 AI Assistants & Work (Google Calendar) · 01 Messaging & News (Telegram) · Best Telegram integration |

**Team:** cassxbt ([@Cassxbt](https://github.com/Cassxbt)).

> **Maturity, stated up front.**
> - Google Calendar and Telegram are real: a live calendar and a live bot, running on a hosted server with HTTPS.
> - The glasses app runs in the official Even Hub simulator 0.9.5. It has **not yet run on physical G2 hardware**.
> - It has been rehearsed with friends playing clients, **not yet with a working stylist's real day**.

## The problem

A stylist is braiding. The client in the chair will run twenty minutes over, and every booking after her is now wrong.

Fixing it today means putting the comb down, picking up a phone and rebooking people one message at a time. Two things make that worse than it sounds, and they compound:

- **The delay doesn't reach everyone.** A gap in the afternoon absorbs it. Messaging all of today's clients worries people whose time never changes.
- **The stylist can't look at a phone.** Their hands are in someone's hair.

## What Mora does

The stylist holds the temple and says *"twenty minutes"*, or swipes, or picks "Running 20 late" from the menu. Then:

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

Each affected client gets their new time with **That works** / **Need another time**. "Need another time" offers three real free times from the stylist's calendar. The client taps one and the booking moves, through the same guarded write as the stylist's change.

<img src="docs/evidence/telegram-client.png" width="360" alt="Telegram: Sam is running about 20 min late. Your 15:40 appointment is now 16:00 to 16:30. Confirmed. Booked. Your appointment with Sam is now Today 18:15 to 18:45.">

<sub>One test phone was linked to two bookings in this run: Ben's notice, confirmed, and Chloe's new time after she picked one.</sub>

## Five gates between a tap and a client's phone

A client hears about a new time only if the change passes every gate. Each is enforced in code and tested.

| Gate | Where | What it refuses |
|---|---|---|
| 1. Reach | `server/src/planner.ts` | Moving anyone the delay doesn't reach. Changing a service's length. Any plan that runs past closing time or into a fixed block (lunch, a school run, a booking Mora didn't make). |
| 2. Read | `glasses/src/main.ts` | Sending anything the wearer hasn't seen. A tap arms a 3-second countdown that a second tap, the menu or leaving cancels. Motion data, exit codes and unknown events never send. When more than one client could still be in the chair, the first tap only confirms who. |
| 3. Bind | `server/src/mora.ts` | A stale tap. The tap carries the id of the plan on the lens; if the calendar changed since, nothing is written and the fresh preview comes back. |
| 4. Write | `server/src/executor.ts`, `journal.ts` | Writing blind. Each booking is journaled before the write, then written with Google's `If-Match` and `sendUpdates=none`. A conflict rolls back what already moved. A failed undo is reported as *needs you*, never as undone. A lost response is settled by reading the calendar. |
| 5. Confirm | `server/src/executor.ts` | Telling anyone too early. Every booking is read back, and its new time checked clear of anything booked meanwhile (a walk-in), before any client is told. On a clash the change is undone and nobody hears a word. |

## Claims you can check

| Claim | Check it |
|---|---|
| The server is live, and Google Calendar and Telegram answer it right now | [/proof](https://35-176-108-9.sslip.io/proof): each row turns red when its check fails |
| On 32 hand-labelled salon days, Mora's plan matches the label every time | `npm run eval`, or [/proof](https://35-176-108-9.sslip.io/proof#evaluation), which runs the same planner and scoring in your browser |
| Against "push everyone back" (what a stylist does by hand today): 0 clients messaged needlessly (vs 16), 0 pushed past closing (vs 3), 0 moved onto a fixed block (vs 2). The labels were written by the team, so this shows the planner does what we intended; the live runs are the outside check | `npm run eval` → [`eval/RESULTS.md`](eval/RESULTS.md) |
| A crash mid-change is put back and nobody is told | `npm run drill:interrupt`, then restart the server · [lens](docs/evidence/lens-6-interrupted.png) |
| A walk-in booked while Mora is writing stops the change before anyone is told | `server/test/executor.test.ts`: "a walk-in booked during the writes…" |
| A long overrun keeps the client who waited through their own slot | `server/test/planner.test.ts`, `server/test/mora.test.ts`, and two labelled days in `eval/days.ts` |
| A self-booking survives a crash between Google and the local link | `server/test/desk.test.ts` |
| Silence never reaches the transcription service | `server/test/voice.test.ts` |
| Everything above | `npm run typecheck && npm test && npm run eval` |

### Success and refusal, captured from live runs

25 Nov 2026: the Even Hub simulator, a real Google Calendar and real Telegram accounts.

| Run | What happened | Lens |
|---|---|---|
| Delay reaches two of three clients | Ben 15:40→16:00 and Chloe 16:10→16:30 moved in Google Calendar. Dan, after a gap, was untouched and got no message. Ben tapped "That works" | [preview](docs/evidence/lens-1-preview.png) · [moved](docs/evidence/lens-3-moved.png) |
| A client declines and picks a new time | Chloe tapped "Need another time", was offered Today 17:00 / Today 18:15 / Tomorrow 09:00 from the calendar's free time, and picked 18:15. Her message now reads "Booked. Your appointment with Sam is now Today 18:15–18:45." | [lens](docs/evidence/lens-4-client-picked.png) |
| **Refused: past closing** | Free at 18:40 would push Ben past 19:00. Nothing is written or sent | [lens](docs/evidence/lens-5-refused-closing.png) |
| **Refused: crash mid-change** | The process was killed after the first of three writes. On restart Mora read the calendar, put Ben back, told nobody, and reopened the lens to say so | [lens](docs/evidence/lens-6-interrupted.png) |
| Hosted end to end, 25 Nov | On the hosted server with `@MoraSalonBot`: a client booked themselves (Start → three free times → booked), and a second booking through `/book` and the QR link was refused. The stylist's lens asked "Anna in chair?" before anything could be sent; confirmed, 20 minutes late reached Ben, the self-booked client and Chloe, and spared Dan. Ben confirmed; the self-booked client picked a new time (and Chloe's offers then included the slot they gave up); Chloe found no time and the lens said "Chloe: no time works, follow up". `/stop` silenced the chat and Start turned it back on. A delay past closing was refused | [chair question](docs/evidence/lens-0-chair-question.png) |
| Voice | Holding the temple and saying "twenty five minutes" became *free at 18:50 (Anna's 18:25 end + 25) · move 2 · spare 1*. Captured late in the evening with closing set to 22:00 (`MORA_CLOSING`); at the default 19:00 the same plan is refused. Speech only sets the preview; a tap still sends | [listening](docs/evidence/lens-7-listening.png) · [heard](docs/evidence/lens-8-heard.png) |

## Remove a sponsor and Mora stops

| Remove | What breaks |
|---|---|
| **Even G2 + Even Hub SDK** | The hands-free moment. Mora's job is the one action a stylist can take mid-braid: glance, say or swipe, tap. It uses the lens, temple input, hold-to-talk on the G2 microphones, and the contextual menu ("Say how late", "Running 20 late", "Someone else in chair"). |
| **Google Calendar API** | The source of truth. Mora keeps no schedule of its own. It reads the calendar, writes conditionally and silently, and verifies every write. |
| **Telegram Bot API** | The client side: notices, bound one-tap replies, clients picking new times themselves, self-booking from a QR code, `/stop`. A decline becomes a new booking without the stylist touching a phone. |

Voice is optional. When it is on, OpenAI `whisper-1` transcribes what the glasses' microphones hear while the stylist holds the temple, or for 4 seconds after "Say how late". Silence is never sent. A strict grammar, not a model, turns the words into a time, so speech can only ever set the preview. No AI reads or writes clients' messages.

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

**Hosting.** One AWS Lightsail instance in London with a static IP, Caddy for automatic HTTPS, and systemd restarting the server on any exit. Daily snapshots back up the journal. The site, the glasses app (`/lens/`) and the API share one HTTPS origin. Everything is in [`deploy/`](deploy).

## What is real, and what is not yet

| | Status |
|---|---|
| Google Calendar reads and conditional writes | **Real**, live account |
| Telegram notices, replies and slot picking | **Real**, live bot, with a friend playing a client on their own iPhone |
| Self-booking (`/book`, QR) and `/stop` | **Real**, exercised live on the hosted server on 25 Nov (see the run below) |
| Voice transcription | **Real**, OpenAI `whisper-1` |
| Glasses app | **Real** Even Hub app, verified in the official simulator 0.9.5. **Not yet run on physical G2 hardware** |
| Hosting | **Real**: HTTPS on AWS Lightsail, live checks on [/proof](https://35-176-108-9.sslip.io/proof) |
| Users | Rehearsed with friends playing clients. Not yet with a working stylist's real day |
| Scope | One salon, one calendar, one fixed time zone offset |

Privacy design, data stored and data flows: [`docs/PRIVACY.md`](docs/PRIVACY.md).

## Run it yourself

```bash
npm ci && npm ci --prefix glasses
npm run typecheck     # server, glasses and site, strict TypeScript
npm test              # 89 server + 15 glasses tests, no network needed
npm run eval          # 32 labelled salon days vs. "push everyone back"
```

To run against your own calendar you need Node 22.13+, a Google Cloud OAuth client (Desktop type, Calendar API enabled) saved as `.keys/google_client.json`, and a Telegram bot token in `.keys/telegram_token`. An OpenAI key in `.keys/openai_key` turns voice on; without it, swipes and menu presets still work. `.keys/` is git-ignored.

The salon defaults are UTC+1, open 09:00–19:00, 45-minute services. [`.env.example`](.env.example) lists every setting.

```bash
npm run connect:google                 # once: sign in as the stylist, saves .keys/google_token.json
npm run server                         # prints a 6-digit pairing code
npm run seed                           # optional: a test day with client links
npm run dev --prefix glasses           # the glasses app
npm run simulate --prefix glasses -- "http://localhost:5173/?pair=<code>"
```

## Project layout

```
server/src   planner · executor · journal · front desk · Google · Telegram · voice · HTTP
server/test  89 tests: planner invariants, fault injection, client flows, voice grammar, HTTP access
glasses/     Even Hub app (Vite + SDK) and 15 tests that drive the real bundle on a virtual clock
eval/        32 labelled salon days and the scoring shared with the site
site/        judge site and proof page, built from the same code
scripts/     connect Google · seed a test day · live crash drill
deploy/      Lightsail: Caddy, systemd, deploy script
docs/        privacy design · captured evidence
```

## AI disclosure

Built by cassxbt with AI coding assistants (Anthropic's Claude) under human direction and review. Every non-trivial change was written against tests, and independent AI reviewers stress-tested each milestone; their findings and fixes are in the commit history.

## License

MIT. Built during **Heads Up: Even Realities Hackathon** (Even Realities × TVM Ventures × Daos Hub), 23–29 Nov 2026. Everything in this repository was written during the event; the work from 23–25 Nov was first committed on the evening of 25 Nov, in logical steps, which is why the history starts there. Only open-source tooling existed before Nov 23: the Even Hub SDK and simulator, TypeScript, Vite and esbuild.
