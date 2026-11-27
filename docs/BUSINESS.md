# Business and safety

What we know, what we are guessing, and what Mora will never do. Every figure below links to its source and says exactly what it measures; none of them measures Mora.

## Who it is for

People whose day is back to back with other people, who cannot look at a phone when the delay happens, and whose next bookings they arranged themselves:

| Who | Why a delay hurts | Why glasses |
|---|---|---|
| Recruiters on interview days | Candidates waiting without word read it as how the company treats them. 52% of candidates say they have been ghosted, and 79% would reapply to a company that gave them feedback ([Greenhouse, 2024](https://www.greenhouse.com/blog/2024-greenhouse-candidate-experience-report)) | Checking a phone mid-interview is rude |
| Stylists, barbers, trainers | Unpredictable days already cost money: UK hair and beauty businesses lose almost 7% of monthly revenue to cancellations ([Fresha, Dec 2025, 200+ businesses](https://www.fresha.com/blog/cancellations-cost-study)). That is cancellations, not lateness; we found no study of lateness itself | Their hands are busy |
| Founders and consultants on calls | One overrun rolls into every call after it | On a call, you are the one talking |

The clearest evidence that telling people early is worth it comes from outside these trades: in J.D. Power's 2018 study of in-home telecom technicians, satisfaction was 871 when the technician arrived on time and 683 when late, and customers contacted before arrival scored 138 points higher ([J.D. Power via Next TV](https://nexttv.com/news/jd-power-on-time-is-on-target-for-customer-satisfaction)). Mora's whole job is that contact, sent only to the people the delay reaches.

## What we do not know yet

- **How often it happens, and how many people one delay reaches.** We have not found a study of either. We are asking working recruiters, HR people, freelancers and a stylist directly; their answers will be published here word for word, including the ones that say no.
- **Whether the people waiting will use Telegram.** In the UAE, WhatsApp is the usual way to contact a business. Telegram is the reference integration, built for the ecosystem this hackathon serves; WhatsApp is the next channel. Mora's notices go through one interface (`NoticePort` in [`executor.ts`](../server/src/executor.ts)), so a second channel is a new adapter, not a new product.

## How it could make money (a hypothesis, not a result)

- **Who pays:** the person wearing the glasses, or their employer for a recruiting team.
- **What for:** a monthly subscription per wearer. The people being moved never pay and never install anything beyond pressing Start in a chat.
- **Why they might:** a delay handled in one sentence, without looking away from the person in front of you, and without worrying the people a delay never reached.
- **What it costs to run:** a small server per business. Google Calendar and the Telegram Bot API are free to use at this scale; voice is the only metered call and is optional.

None of this has been tested with a paying customer.

## What Mora will never do

| Never | How the code holds the line |
|---|---|
| Let a model decide who moves | The planner is deterministic and pure ([`planner.ts`](../server/src/planner.ts)). Speech only sets a time on the preview, through a strict grammar |
| Send without the wearer seeing it | A tap arms a 3-second countdown; a second tap, the menu or leaving cancels it ([`glasses/src/main.ts`](../glasses/src/main.ts)) |
| Tell someone before the calendar agrees | Writes are conditional and silent, read back and checked for clashes before any message ([`executor.ts`](../server/src/executor.ts)) |
| Move a booking it did not make | Only events carrying Mora's private marker can move; everything else is a fixed block |
| Message a stranger | The bot writes only to a chat that pressed Start on its own link |
| Read anyone's messages, or use them for AI | No message content is stored or sent to a model ([`PRIVACY.md`](PRIVACY.md)) |
| Touch money | There are no payments anywhere in Mora |

The full data map, retention and limits are in [`PRIVACY.md`](PRIVACY.md).
