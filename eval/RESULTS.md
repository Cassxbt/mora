# Mora planner evaluation

32 hand-labelled salon days (`eval/days.ts`): overruns, gaps, cascades, cleanup buffers, closing time, fixed blocks, and a wearer correcting who is in the chair. 6 of them have a correct answer of "refuse and send nothing".

| | Mora | Push everyone back |
|---|---:|---:|
| Days matching the labelled answer | **32/32** | n/a |
| Clients messaged | 36 | 61 |
| Clients messaged though the delay never reached them | **0** | 16 |
| Clients pushed past closing time | **0** | 3 |
| Clients moved on top of a fixed block | **0** | 2 |

Both columns are measured the same way. Reproduce with `npm run eval`.

| Day | Mora |
|---|---|
| long overrun: Ben waited through his whole slot | correct |
| long overrun, but Ben was seen first and is in the chair | correct |
| gap absorbs the whole delay | correct |
| next client moves, gap protects the rest | correct |
| back-to-back cascade until a gap | correct |
| long braids overrun reaches three clients | correct |
| delay exactly fills the gap | correct |
| one minute past the gap | correct |
| on time: nobody moves | correct |
| finished early: nobody is pulled forward | correct |
| closing time stops the plan | correct |
| last client ends exactly at closing | correct |
| closing reached deep in the cascade | correct |
| fixed school run blocks the cascade | correct |
| fixed lunch after a gap is never reached | correct |
| cleanup buffer between moved clients | correct |
| buffer pushes into the next booking | correct |
| nobody in the chair, stylist late to open | correct |
| nobody in the chair, gap before first client | correct |
| different service lengths are kept | correct |
| big delay with a long afternoon gap | correct |
| fixed block already passed is irrelevant | correct |
| two fixed blocks, the cascade ends before both | correct |
| cascade ends exactly at a fixed block | correct |
| cascade overlaps a fixed block by a minute | correct |
| late in the day, everything still fits | correct |
| late in the day, the last client cannot fit | correct |
| short services stack tightly | correct |
| wearer says the other client is in the chair | correct |
| single client day | correct |
| every remaining client reached | correct |
| fixed block first in line | correct |
