# Rates used by the oracle

Hand-transcribed from `test/fixtures/pricing-2026-12-19.md` (the pricing page as fetched on 2026-12-19), not from
cc-cost's code. Dollars per million tokens. `derive.mjs` holds the same numbers, typed in again from this file.

## Model table ("Model pricing")

| Model id | Page row | Input | Write 5m | Write 1h | Read | Output |
|---|---|---|---|---|---|---|
| `claude-opus-5-5` | Claude Opus 5.5 | 4 | 5 | 8 | 0.20 | 20 |
| `claude-sonnet-5-5` | Claude Sonnet 5.5 | 2 | 2.50 | 4 | 0.10 | 10 |
| `claude-haiku-5-5`, prompt ≤ 100,000 | Claude Haiku 5.5 (for prompts up to 100,000 tokens) | 0.10 | 0.125 | 0.20 | 0.01 | 0.50 |
| `claude-haiku-5-5`, prompt > 100,000 | Claude Haiku 5.5 (for prompts over 100,000 tokens) | 0.50 | 0.625 | 1 | 0.05 | 2.50 |

Footnote 2 of the page: cache hits on Opus 5.5 and Sonnet 5.5 are 0.05 × input (0.20 = 0.05 × 4, 0.10 = 0.05 × 2),
which the table already shows.

## Long prompts ("Long context pricing")

"A request whose prompt is over 100,000 tokens pays higher prices. A request's prompt length counts all of its input
tokens, including cache reads and cache writes." So prompt = input + write 5m + write 1h + read; exactly 100,000 is not
over; the whole call is priced at the higher row.

## Fast mode ("Fast mode pricing")

| Model id | Input | Output | Write 5m (1.25 × input) | Write 1h (2 × input) | Read (0.05 × input, Opus 5.5) |
|---|---|---|---|---|---|
| `claude-opus-5-5-fast` | 8 | 40 | 10 | 16 | 0.40 |

"Prompt caching multipliers … apply on top of fast mode prices." The cache multipliers are the page's ("5-minute cache
write 1.25x", "1-hour cache write 2x", Opus 5.5 cache hit 0.05x). docs/how-it-works.md says the same: "Fast-mode calls
(`usage.speed == "fast"`) use the fast rates, with the cache multipliers applied to them, and appear as `<model>-fast`."

## Server tools

- Web search: "$10 USD per 1,000 searches", so $0.01 per `server_tool_use.web_search_requests`, on top of tokens.
- Web fetch: "no additional charges beyond standard token costs": `web_fetch_requests` are counted, not priced.

## Plan prices (per month)

| Plan | Price | Source |
|---|---|---|
| Pro | $20 | claude.com/pricing (monthly billing) |
| Max 5x | $100 | claude.com/pricing |
| Max 20x | $200 | claude.com/pricing |
| Team Standard | $25 | docs/configuration.md ("Team Standard ($25)") |
| Team Premium | $125 | docs/configuration.md ("Team Premium ($125 a month)") |
| Sponsored / free | not in any multiple | docs/configuration.md ("its cost shows, but it stays out of the plan multiple") |
