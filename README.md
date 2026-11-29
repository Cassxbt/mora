<div align="center">

<img src="assets/cover.png" alt="Mora: running late, handled from the lens" width="100%" />

&nbsp;

[![CI](https://github.com/Cassxbt/mora/actions/workflows/ci.yml/badge.svg)](https://github.com/Cassxbt/mora/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Tests](https://img.shields.io/badge/tests-145%20passing-10b981)
![Even G2](https://img.shields.io/badge/Even%20G2-Even%20Hub%20SDK%200.0.16-111111)
![Sponsors](https://img.shields.io/badge/Google%20Calendar%20·%20Telegram-live-26A5E4)
[![Live](https://img.shields.io/badge/live-moralens.xyz-0c0e0d)](https://moralens.xyz)

### Mora works out who your delay actually reaches, moves only them, and lets each one decide.

You are forty minutes into an interview that is going well, and it will run over. Three candidates are waiting. **Mora on Even G2** turns one spoken phrase into a plan: it moves only the bookings the delay reaches in **Google Calendar**, asks each person on **Telegram**, and leaves one thing on your lens: who still needs you.

**[ ▶ Demo video ](https://youtu.be/g-lEr_9h3ug)** · **[ Try it on your phone ↗ ](https://moralens.xyz/try)** · **[ Proof ↗ ](https://moralens.xyz/proof)** · **[ Verify in 90 seconds ](#verify-it-yourself-in-90-seconds)** · **[ Run it locally ](#run-it-locally)**

</div>

## ▶ Demo

Sam's interview runs over with three candidates waiting. Sam says *"twenty five minutes"*. The lens shows that only Ben and Chloe are reached; Dan, after a gap, is spared and never messaged. One tap, three seconds to stop it, then each phone gets its new time. Chloe asks for another time and picks one herself. The lens ends with one line: who still needs Sam.

**[▶ Watch the 2-minute demo](https://youtu.be/g-lEr_9h3ug)**. The lens text in the video is Mora's verbatim output, the phone is a real iPhone recording of @MoraDemoBot, and the /proof shots are live captures. Every frame below is a capture from a live run in the Even Hub simulator.

<table>
<tr>
<td><img src="docs/evidence/lens-1-preview.png" width="290" alt="Lens: FREE AT 16:00, Anna in chair. Move 2, spare 1. 15:40 > 16:00 Ben. 16:10 > 16:30 Chloe."></td>
<td><img src="docs/evidence/lens-2-countdown.png" width="290" alt="Lens: Sending to 2 in 3s. Tap to stop."></td>
<td><img src="docs/evidence/lens-4-client-picked.png" width="290" alt="Lens: Chloe picked 18:15 instead. Nothing else needs you."></td>
</tr>
<tr>
<td><b>Preview.</b> Only the people the delay reaches. Dan is spared.</td>
<td><b>One tap, 3 seconds to stop.</b> Nothing is written until it ends.</td>
<td><b>Only exceptions stay.</b> Chloe picked a new time on Telegram.</td>
</tr>
</table>

<sub>Captured in the official Even Hub simulator 0.9.5 against a real Google Calendar and real Telegram accounts, 25 Nov 2026, in the salon profile ("in chair"). The interview and calls profiles change only these words.</sub>

## Contents

[The problem I set out to solve](#the-problem-i-set-out-to-solve) · [One engine, three kinds of day](#one-engine-three-kinds-of-day) · [What I built](#what-i-built) · [Verify it yourself in 90 seconds](#verify-it-yourself-in-90-seconds) · [Five gates](#five-gates-between-a-tap-and-a-phone) · [Success and refusal](#success-and-refusal-from-live-runs) · [How Mora uses Even G2, Google Calendar and Telegram](#how-mora-uses-even-g2-google-calendar-and-telegram) · [Architecture](#architecture) · [Engineering decisions](#engineering-decisions-and-the-hard-problems) · [What is real](#whats-real-vs-simplified--the-honesty-table) · [Run it locally](#run-it-locally)

## The problem I set out to solve

Your day breaks at the one moment you can't fix it: the meeting in front of you runs over, and every booking after it is now wrong. Fixing it today means looking away from the person you are with and rebooking people one message at a time. Two things make it worse than it sounds, and they compound:

- **The delay doesn't reach everyone.** A gap later in the day absorbs it. Messaging the whole afternoon worries people whose time never changes, and pushing everyone back can push someone past closing or into a meeting that cannot move.
- **You can't reach for your phone.** In an interview it reads as rude. With your hands in someone's hair it is impossible. On a call, you are the one talking.

Most calendar apps on glasses answer one question: *what's next?* Mora answers the harder one: **who does my delay actually reach, and has each of them agreed to the new time?**

## One engine, three kinds of day

The planner, the gates and the messages are the same in every profile. `MORA_PROFILE` changes only the words.

| Profile | Who | The moment | On the lens | On their phone |
|---|---|---|---|---|
| `interview` | Recruiters, hiring managers | An interview runs long; candidates are in the lobby | `With Anna?` | "Your 11:00 interview is now 11:25–11:55." |
| `studio` | Stylists, barbers, trainers | Hands busy with the client in the chair | `Anna in chair?` | "Your 15:40 appointment is now 16:00–16:30." |
| `calls` | Founders, investors, consultants | A call overruns into three more | `On a call with Anna?` | "Your 14:00 call is now 14:25–14:55." |

The evidence so far is salon-shaped: the 32 labelled days and the live runs use the studio profile. Same planner, different calendars.

## What I built

1. **Hear.** Hold the temple and say *"twenty five minutes"*, or swipe, or pick a preset. A strict grammar, not a model, turns words into a time.
2. **Reach.** The planner finds exactly who the delay reaches, stops at gaps, and refuses plans that run past closing or into a fixed block.
3. **Read.** The lens names who moves. A tap arms a 3-second countdown. When more than one person could be the one you are with, the first tap only confirms who.
4. **Write.** Each booking is journaled, then moved with Google's `If-Match` and `sendUpdates=none`. A conflict rolls back what already moved.
5. **Confirm.** Every write is read back and checked clear of anything booked meanwhile, before anyone hears a word.
6. **Ask.** Each person gets their new time on Telegram: **That works** or **Need another time**, which offers three real free times they can take themselves.
7. **Exceptions.** The lens keeps only what still needs you: who declined, who has not answered, who has no Telegram.

## Verify it yourself in 90 seconds

**1. Run the loop on your own phone.** Open [/try](https://moralens.xyz/try), pick a day, press Start in Telegram, make Sam late. The message lands on your phone, you answer it, and Sam's lens updates on the page. Each visitor gets a private demo day running the production planner, executor, journal and bot; only the calendar is in memory ([what is real](#whats-real-vs-simplified--the-honesty-table)).

**2. Ask the live server.**

```bash
curl https://moralens.xyz/health
# {"revision":"…","calendar":{"ok":true,"ms":198},"telegram":{"ok":true,"ms":42},"voice":true,
#  "recovery":{"at":…,"ok":true},"clients":{…},"sandboxes":…}
```

The [proof page](https://moralens.xyz/proof) shows the same checks, turns a row red when it fails, and recomputes the evaluation in your browser.

**3. Run every claim.**

```bash
npm ci && npm ci --prefix glasses
npm run typecheck && npm test && npm run eval   # 118 server + 27 glasses tests · 32/32 labelled days
```

## Five gates between a tap and a phone

A person hears about a new time only if the change passes every gate. Each is enforced in code and tested.

| Gate | Where | What it refuses |
|---|---|---|
| 1. Reach | [`planner.ts`](server/src/planner.ts) | Moving anyone the delay doesn't reach. Changing a booking's length. Any plan past closing or into a fixed block. |
| 2. Read | [`glasses/src/main.ts`](glasses/src/main.ts) | Sending what the wearer hasn't seen. Motion data, exit codes and unknown events never send. Every gesture gets visible feedback, and none can block the tap that stops a send. |
| 3. Bind | [`mora.ts`](server/src/mora.ts) | A stale tap. The tap carries the id of the plan on the lens; if the calendar changed since, nothing is written and the fresh preview comes back. The server, not only the glasses, refuses an unconfirmed "who are you with". |
| 4. Write | [`executor.ts`](server/src/executor.ts), [`journal.ts`](server/src/journal.ts) | Writing blind. Journal first, conditional write second. A failed undo is reported as *needs you*, never as undone. A lost response is settled by reading the calendar. |
| 5. Confirm | [`executor.ts`](server/src/executor.ts) | Telling anyone too early. Read back, then check the new times against anything booked meanwhile. On a clash the change is undone and nobody hears a word. |

## Success and refusal, from live runs

25 Nov 2026: the Even Hub simulator, a real Google Calendar and real Telegram accounts.

| Run | What happened | Lens |
|---|---|---|
| Delay reaches two of three | Ben 15:40→16:00 and Chloe 16:10→16:30 moved in Google Calendar. Dan, after a gap, was untouched and got no message | [preview](docs/evidence/lens-1-preview.png) · [moved](docs/evidence/lens-3-moved.png) |
| A client declines and picks | Chloe tapped "Need another time", was offered 17:00 / 18:15 / tomorrow 09:00 from the calendar's free time, and picked 18:15 | [lens](docs/evidence/lens-4-client-picked.png) |
| **Refused: who is in the chair?** | Two clients could have been in the chair. The lens asked "Anna in chair?" and nothing could be sent until the wearer confirmed | [lens](docs/evidence/lens-0-chair-question.png) |
| **Refused: past closing** | Free at 18:40 would push Ben past 19:00. Nothing written, nothing sent | [lens](docs/evidence/lens-5-refused-closing.png) |
| **Refused: crash mid-change** | The process was killed after the first of three writes. On restart Mora read the calendar, put Ben back, told nobody, and said so on the lens | [lens](docs/evidence/lens-6-interrupted.png) |
| Hosted end to end | On the hosted server: a client booked themselves on Telegram; a second booking was refused; a delay reached three clients and spared one; one confirmed, one picked a new time (the freed slot was then offered to the next), one found no time and the lens said "follow up"; `/stop` and Start; a delay past closing refused | [chair question](docs/evidence/lens-0-chair-question.png) |
| Voice | "twenty five minutes" became *free at 18:50 · move 2 · spare 1*. Speech only sets the preview; a tap still sends | [listening](docs/evidence/lens-7-listening.png) · [heard](docs/evidence/lens-8-heard.png) |

Against the simple rule "push everyone after the delay back and tell them all", on 32 hand-labelled days: **0 people messaged needlessly (vs 16), 0 pushed past closing (vs 3), 0 moved onto a fixed block (vs 2)**. The team wrote the labels, so this shows the planner does what we intended; the live runs are the outside check. [`eval/RESULTS.md`](eval/RESULTS.md)

## How Mora uses Even G2, Google Calendar and Telegram

| Remove | What breaks |
|---|---|
| **Even G2 + Even Hub SDK** | The hands-free moment, which is the product. Text containers on the 576×288 lens, temple tap, swipe and long-press, hold-to-talk on the G2 microphones (`audioControl`), the contextual menu ("Say how late", "Running 20 late", "With someone else"), and `shutDownPageContainer(1)` on double-tap. Shipped as an Even Hub package built by `npm run pack` ([`glasses/pack.mjs`](glasses/pack.mjs)) and submitted to the Even Hub store. |
| **Google Calendar API** | The source of truth. Mora keeps no schedule of its own: `events.list` to read, `events.patch` with `If-Match` and `sendUpdates=none` to move, read-back to verify, private `extendedProperties` to recognise its own bookings. |
| **Telegram Bot API** | Everyone else's side: `sendMessage` with inline buttons bound to one booking and one change, `editMessageText` when they pick a time, deep-link Start for consent, self-booking, `/stop`. A decline becomes a new booking without the wearer touching a phone. |

Voice is optional. With a key, OpenAI `whisper-1` transcribes only while the temple is held, or for 4 seconds after "Say how late". Silence is never sent. No AI reads or writes anyone's messages, and no model ever decides who moves.

## Architecture

```mermaid
flowchart LR
  subgraph G2["Even G2 · Even Hub SDK"]
    lens["Lens: one card"]
    input["Temple touch<br/>hold-to-talk"]
  end
  subgraph Server["Mora server · Node 22, zero runtime deps"]
    planner["Planner<br/>who the delay reaches"]
    exec["Executor<br/>serial · journaled · reconciling"]
    journal[("SQLite journal")]
    desk["Front desk<br/>offers · picks · self-booking"]
  end
  cal[("Google Calendar")]
  tg["Telegram Bot API"]
  phone["Their phone"]

  input -- "speech / swipe / tap" --> planner
  planner --> exec
  exec -- "If-Match · sendUpdates=none · read-back" --> cal
  exec --> journal
  exec -- "notice only after every write is verified" --> tg
  tg <--> phone
  phone -- "That works / Need another time / pick" --> desk
  desk --> exec
  Server -- "preview · exceptions only" --> lens
```

**Hosting.** One AWS Lightsail instance in London with a static IP, Caddy for automatic HTTPS, systemd restarting on any exit, daily snapshots. The site, the glasses app (`/lens/`) and the API share one HTTPS origin ([`deploy/`](deploy)). Judge sandboxes run in the same process, isolated per visitor, through a separate demo bot.

## Engineering decisions and the hard problems

**No model decides who moves.** The planner is deterministic and pure, and the voice grammar can only set the time on a preview. A wrong transcription costs a swipe, never a wrong message.

**Notify only after the calendar says yes.** Google's own update emails would go out per write, before the whole plan is verified, and a rolled-back plan would send a second email. So every write is silent, and Mora tells people itself, once, after the read-back.

**When it is unclear who you are with, ask.** An independent review built a schedule where the confident default would have told the person in front of you that their slot starts later. Now, whenever more than one person could be "with you", the first tap only confirms who, and the server refuses a send without it.

**A refused delete is not a delete.** Cleaning up a self-booking that lost a race once treated Google's 403 as success, which would have left a booking nobody owned. Removal now counts only on 2xx, 404 or 410, and the person is re-offered times only once the cleanup is verified.

**The judge sandbox runs production code.** Each visitor of `/try` gets the real planner, executor, journal and bot over an in-memory calendar that keeps Google's conditional-write rules. A Start link belongs to the first account that presses it, the bot messages only chats that pressed Start, and Sam's day always reads mid-morning so it works in any time zone.

## What's real vs simplified — the honesty table

| Capability | Status |
|---|---|
| Google Calendar reads and conditional writes | **Real.** Live account on the hosted server |
| Telegram notices, replies, picking a new time, self-booking, `/stop` | **Real.** Live bot, exercised end to end on the hosted server on 25 Nov |
| Judge sandbox at `/try` | **Real** Telegram and production planner, executor and journal. **Simplified:** the calendar is in memory, and Ben, Chloe and Dan are simulated clients who confirm on their own |
| Voice | **Real.** OpenAI `whisper-1`, optional |
| Glasses app | **Real** Even Hub app, verified in the official simulator 0.9.5 and submitted to the Even Hub store (version 1.0.3, in review since 28 Nov). **Not yet run on physical G2 hardware**, so the store's locked-phone check is untested |
| Profiles | **Real.** The interview and calls profiles change wording only; the labelled evaluation and live runs used the studio profile |
| Users | Rehearsed with people playing clients. **Not yet a working professional's real day** |
| Scope | One calendar per server, one fixed time-zone offset |

Privacy design, the two app permissions, data stored and data flows: [`docs/PRIVACY.md`](docs/PRIVACY.md), also served at [moralens.xyz/privacy](https://moralens.xyz/privacy). Who it is for, what we do not know yet, a pricing hypothesis and what Mora will never do: [`docs/BUSINESS.md`](docs/BUSINESS.md).

## Run it locally

```bash
npm ci && npm ci --prefix glasses
npm run typecheck     # server, glasses and site, strict TypeScript
npm test              # 118 server + 27 glasses tests, no network needed
npm run eval          # 32 labelled days vs "push everyone back"
```

Against your own calendar: Node 22.13+, a Google OAuth client (Desktop type, Calendar API on) at `.keys/google_client.json`, and a Telegram bot token at `.keys/telegram_token`. `.keys/openai_key` turns voice on; `.keys/telegram_token_demo` turns judge sandboxes on. `.keys/` is git-ignored, and [`.env.example`](.env.example) lists every setting.

```bash
npm run connect:google                 # once: sign in, saves .keys/google_token.json
npm run server                         # prints a 6-digit pairing code
npm run dev --prefix glasses           # the glasses app
npm run simulate --prefix glasses -- "http://localhost:5173/?pair=<code>"
MORA_API=https://your.server npm run pack --prefix glasses   # the Even Hub package, with its SHA-256
```

```
server/src   planner · executor · journal · front desk · sandboxes · Google · Telegram · voice · HTTP
server/test  118 tests: planner invariants, fault injection, client flows, sandboxes, voice, HTTP
glasses/     Even Hub app, its package script, and 27 tests that drive the real bundle on a virtual clock
eval/        32 labelled days and the scoring shared with the site
site/        judge site, /try and /proof, built from the same code
deploy/      Lightsail: Caddy, systemd, deploy script
docs/        privacy · terms · business notes · captured evidence
```

## AI disclosure

Built by cassxbt with AI coding assistants (Anthropic's Claude) under human direction and review. Independent AI reviewers stress-tested each milestone; their findings and the fixes are in the commit history.

## License

MIT. Built for **Heads Up: Even Realities Hackathon** (Even Realities × TVM Ventures × Daos Hub), 23–29 Nov 2026 · **Track 04 AI Assistants & Work** (main) · **Track 01 Messaging & News** (second track: one flow joins Google Calendar and Telegram) · **Best Telegram integration**. **Team:** cassxbt ([@Cassxbt](https://github.com/Cassxbt)).

Everything here was written during the event. The work from 23–25 Nov was first committed on the evening of 25 Nov, in logical steps, which is why the history starts there. Only open-source tooling existed before 23 Nov: the Even Hub SDK and simulator, TypeScript, Vite and esbuild.
