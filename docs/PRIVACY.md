# Privacy and safety design

Mora handles a stylist's calendar and their clients' chats. The design rule is simple: keep the least that still lets the stylist act, and never act on someone's booking without a tap from a person entitled to make it.

## Who can change what

| Actor | Can | Cannot |
|---|---|---|
| Stylist, on the glasses | Move the bookings the delay reaches, after seeing the preview (every move by name, up to six, then a count) and letting a 3-second "tap to stop" window pass | Send anything by voice alone: speech only sets the time on the preview |
| Client, on Telegram | Confirm their own new time, pick another free time for their own booking, book one new time, `/stop` | Touch anyone else's booking. A reply is bound to one booking, one change and one chat; a forwarded button does nothing for another account, and a link belongs to the first account that presses Start on it |
| Anyone on Telegram | Ask the bot for free times and book one appointment under their Telegram first name. At most one upcoming booking per account and 3 offers a minute | Touch any existing booking, or read anyone else's |
| Anyone else | Read `/health`: the running commit, when the server started, whether Google Calendar, Telegram and the demo bot answer and how fast, when the recovery loop last ran, whether a voice key is loaded, how many judge sandboxes are open, and when a client last booked themselves or picked a new time (timestamps only). No client data, checked at most every 30 seconds. Open a judge sandbox (below) | Anything else. The real salon answers only a paired device; pairing codes are rate-limited per visitor (5 tries a minute), and a sandbox key reaches only its own sandbox |

## What Mora stores

One SQLite file on the stylist's own server (`mora.db`):

- **Schedule changes**: which bookings moved, from when to when, the calendar version each change was checked against, and each client's reply. The client's label is whatever the stylist titled the booking.
- **Client links**: a random token, the booking it belongs to, the client's Telegram chat id once they press Start, and whether they sent `/stop`. A link binds to one chat only.
- **Open time offers**: the free times offered to a client, single use, valid 15 minutes, and deleted once more than a day old (checked each time a new offer is saved).

Mora does **not** store message text, phone numbers, Telegram usernames or audio (OpenAI's own API data retention applies to the clip it transcribes). A self-booking client's Telegram first name becomes the calendar entry's title, so the stylist knows who is coming. Silence and very short audio are discarded before any transcription request is made.

## Judge sandboxes

The demo page at `/try` opens a private demo day per visitor, so judges never share state with each other or with the real salon.

| | |
|---|---|
| What is real | The planner, executor, front desk, journal and Telegram bot are the production code. The judge's own phone receives the notice through a separate demo bot and answers it |
| What is simulated | The calendar is held in memory with Google's conditional-write rules. Ben, Chloe and Dan are simulated clients that confirm on their own; the page says so |
| What is kept | The judge's Telegram chat id, inside that sandbox only, in memory. The judge appears as "Guest" on the lens and in any booking they make, never by their Telegram name. A sandbox is deleted after 30 minutes with no request from its page or its chat (the page stops checking after 10 minutes), when it gives way to a new judge, or when the server restarts. Nothing from it is written to disk |
| Limits | 20 new sandboxes per visitor per 10 minutes and 50 at once; when all 50 are taken, one idle for 5 minutes or more gives way. 30 voice transcriptions per sandbox. The demo bot messages only a chat that pressed Start on that sandbox's link, and a link belongs to the first account that presses it |

## Where data goes

| Service | What it receives | Why |
|---|---|---|
| Google Calendar (the stylist's own account) | Reads today and tomorrow. Changes only start and end times, conditionally (`If-Match`) and silently (`sendUpdates=none`). Creates an entry only when a client books themselves | The calendar stays the source of truth |
| Telegram Bot API | The new time and two buttons, sent only to clients who pressed Start on their own link. Free times, sent to anyone who asks the bot to book | Telegram is how clients answer and book |
| OpenAI transcription (`whisper-1`), optional | What the glasses' microphones hear while the stylist holds the temple, or for 4 seconds after "Say how late", sent once. That can include nearby voices | Turning "twenty minutes" into a number |

No AI reads clients' messages or drafts anything to them. Every word a client receives is a fixed template. Voice is parsed by a strict grammar, not a model, so speech can only ever choose a time.

## App permissions

The Even Hub package asks for exactly two permissions.

| Permission | Used for | Never used for |
|---|---|---|
| `network`, whitelisted to `https://moralens.xyz` | Reading today's appointments and sending the change the wearer approved | Any other server, analytics or tracking |
| `g2-microphone` | Hearing how late the wearer is running, only while they hold the temple or for 4 seconds after "Say how late". The audio is sent once for transcription and Mora does not store it | Listening in the background, or anything but setting a time on the preview |

## Clients stay in control

- Nobody is messaged unless they tapped their own link and pressed Start (Telegram enforces this too).
- `/stop` ends all messages about existing bookings and cancels the chat's open offers at once; pressing Start on their link again resumes them. The chat id stays tied to the client's existing bookings, muted, for two reasons: nobody else can claim those booking links, and the one-booking-per-client limit still holds. Anything the client had not settled shows on the stylist's lens as "call".
- A client who cannot be reached is never silently dropped: the lens tells the stylist to call.

## Contact and deletion

Mora is built by cassxbt. To ask what Mora holds about you, or to have it deleted, email lillycassie9@gmail.com. A client can also send `/stop` to the bot at any time; a judge's demo day is deleted on its own after 30 idle minutes.

## Known limits

- Single salon, single server. Judge sandboxes are isolated from each other and from the salon in memory; there is no multi-tenant isolation for real businesses yet.
- The journal is not pruned automatically yet. It holds only the fields above.
- The published glasses package talks only to `https://moralens.xyz`; the packaging script refuses any other origin. The development manifest also allows `http://localhost:8787`.
- The pairing code stays valid until the server restarts with a new one, and one device key serves every paired pair of glasses. Unpairing means deleting `.keys/device_key` and restarting. Pairing attempts are limited to 5 a minute per visitor, so a guesser slows only themselves.
- A self-booking's calendar title is the client's Telegram first name, which they choose.
