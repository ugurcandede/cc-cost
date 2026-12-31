# The oracle

A fixed set of Claude Code transcripts with answers worked out without cc-cost's code, which every terminal report and
every figure on the page is checked against (`test/oracle/cli.test.ts`, `test/oracle/page.test.ts`,
`test/browser/oracle.test.ts`).

- `desk/`, `laptop/`: the Claude Code folders of two pretend machines, plain JSONL as Claude Code writes it (committed;
  nothing is generated at test time). Only the shapes cc-cost reads are present (`docs/how-it-works.md`, the line
  shapes of `test/scan/`).
- `rates.md`: the prices, typed in by hand from `test/fixtures/pricing-2026-12-19.md`, and the plan prices.
- `derive.mjs`: plain Node, no import from `src/`: reads the folders, applies the documented rules, writes
  `expected.json`. `node test/fixtures/oracle/derive.mjs` rewrites it; the committed file is what the tests read.
- `expected.md`: the same answers worked by hand for at least one figure of every kind, and the meaning taken for each
  figure, with where it comes from. A figure marked *assumed* rests on a reading of a label, not on a documented rule.

## The setting

| | |
|---|---|
| Time zone | `Europe/Berlin` on both machines and in the browser: CEST (UTC+2) until 2026-10-25 01:00 UTC, CET (UTC+1) after |
| Now | 2026-11-12 14:20 UTC = 15:20 CET, a Thursday |
| Syncs | desk at 13:10 UTC (14:10 CET), laptop at 14:00 UTC (15:00 CET), each once, both with `--offline` (bundled prices) |
| Machines | `desk` (folder `claude`), `laptop` (folders `claude` and `claude-club`) |
| Accounts | Personal (Max 5x, $100), Work (Team Premium, $125), Club (sponsored / free), named and planned in each machine's config |
| `cleanupPeriodDays` | not set: Claude Code's default, 30 |

Login ids (`accountUuid` / `organizationUuid`, fake UUIDs `00000000-0000-4000-8000-000000000161` / `…177` and so on):
Personal 161/177, Work 162/178, Club 163/179. Each folder's `.claude.json` holds its current login: desk `claude` and laptop
`claude` are logged in to Work, laptop `claude-club` to Club. A folder other than `~/.claude` keeps its login inside
itself (docs/configuration.md, "Accounts and plans").

Projects come from each call's `cwd`: `/oracle-fixture/api`, `/oracle-fixture/web` and
`/oracle-fixture/a-very-long-project-name-for-layout-checks-0123456789`. None of these folders exists, and no parent
is a git repository, so the project is the folder's name (docs/how-it-works.md, "Days, projects, attribution").

## The calls and why each is there

39 calls once duplicates are removed (43 assistant lines with usage). Ids `c01`…`c39` are in each line's message id
(`msg_oracle_cNN`) and request id (`req_oracle_cNN`).

| Calls | Machine, folder | Session | Account | What it checks |
|---|---|---|---|---|
| c01–c02 | desk, claude | de5c0001 | Personal | a day outside the 30-day window (Oct 10), in "all" only and in the 30 days before it; thinking tokens |
| c03–c06 | desk, claude | de5c0002 | Personal | a skill (c03, `code-review`) and an MCP server (c04, `github`); c05–c06 are an `Explore` subagent in `de5c0002/subagents/`, a file without an owner record, so they take the session's owner from the main file |
| c07–c10 | desk, claude | de5c0003 | Personal | the long project name; c07 at 23:30 CEST on Oct 24 and c08 at 00:30 on Oct 25 (a session across local midnight); c09 at 02:30 CEST and c10 at 02:30 CET, the local hour 02 that happens twice at the DST change; one 5-hour window from 23:30 CEST to 03:30 CET |
| c11–c15 | desk, claude | de5c0004 | Personal, then Work | the login switch: an owner record for Personal, three Personal calls, a rejected `five_hour` limit at 11:30, 11:32 and 11:40 UTC with one `resetsAt` (13:00 UTC; one hit), then an owner record for Work and two Work calls. The hit fixes Personal's window to 08:00–13:00 UTC (computed from the calls it would be 08:40–13:40) |
| c16–c19 | desk, claude | de5c0005 | Work | no owner record anywhere for the session, so the folder's current login (Work). c16 fast mode on Opus 5.5 (`-fast` rates); c17 the legacy `cache_creation_input_tokens` without the 5m/1h split (5m tier); c18 streaming partials (output 1, 64, 1,350: the 1,350 copy counts); c19 two copies with equal output, the first in the file counts (read 38,000, not 39,000) |
| (c17 copy) | desk, claude | file de5c0009 | | a resumed session's file holding an exact copy of c17: counted once |
| c20 | desk, claude | de5c0007 | Work | a background call (`sessionKind: "bg"`) at 07:52:10 UTC, the first Work activity of the day: it starts Work's window at 07:52 |
| c21–c24 | desk, claude | de5c0006 | Work | today; c23 has a prompt over 500,000 (the top context bucket); c24 at 12:55 falls in Work's second window of the day |
| c25–c28 | laptop, claude | 1a970001 | Work | Haiku 5.5 prompts of exactly 100,000 (c25, ordinary price), 100,001 (c26, long-prompt price) and 240,000 (c27); Sonnet c28 |
| c29–c30 | laptop, claude | 1a970002 | Work | 23:40 CET on Nov 11 and 00:10 CET on Nov 12: across midnight, one window into today |
| c31–c34 | laptop, claude | 1a970003 | Work | today on the second machine: Work's windows join both machines' calls; c33 at 12:52:30 UTC is the minute Work's first window ends (07:52 + 5 h), so it opens the next one (12:52–17:52 UTC, open now, 3 h 32 m left) |
| c35–c37 | laptop, claude-club | c1ab0001 | Club | a sponsored account; c35 three web searches (priced), c36 two web fetches (not priced), c37 a 5-minute cache write; a rejected `seven_day` limit at 15:50 UTC (a hit, not a 5-hour window) |
| c38–c39 | laptop, claude-club | c1ab0002 | Club | today, project `api` on the second machine (projects add up across machines); Club's window open now, 3 h 45 m left |

User lines carry the timestamp of the call after them, so a session's first and last time are the same whether or not
they are counted.

## The second fixture: limit resets (`resets/`)

One machine `solo` (folder `claude`, logged in to "Solo", Max 5x, ids …164 / …180), ten Sonnet 5.5 calls r01–r10 on
Nov 18–20 and two rejected five_hour hits, synced at 2026-11-20 18:45 UTC, reports at 19:00 UTC (20:00 CET). Kept apart so
the main fixture's figures stay as they are. It checks the reset rules of docs/how-it-works.md "5-hour windows":

| Day | What | Expected windows (local) |
|---|---|---|
| Nov 18 | a hit at 20:10 resetting at 22:00, no call between 15:00 and 23:30 | 10:00–15:00, **17:00–22:00 with no call and 1 hit**, 23:30–04:30 |
| Nov 19 | local hour 14 holds two calls at 14:05, one at 14:30, one at 14:40; the next window starts at 14:30 | 09:20–14:20 (2 whole calls), 14:30–19:30 (3): minute shares 1/3 and 2/3 of 4 calls, by the largest remainder |
| Nov 20 | calls at 08:55 and 11:00, a hit at 13:00 resetting at 15:00, a call at 18:30 | **08:55–10:00** (cut at the reset's start), **10:00–15:00** (1 hit), 18:30–23:30 open, 3h 30m left |

A second machine, `solo-two` (synced at 18:50 UTC), has one call (r11, Nov 20 11:30) and records the Nov 20 hit again
(13:02, same reset time): one limit period, counted once in the windows, the limit hits, `plan` and `insights`.

expected.md §10 works each by hand.

## What it does not cover

- Totals are a few dollars, so thousands separators and amounts in K are not exercised on the page.
- A session working in a subfolder of a repository, and a worktree: they need real git folders, which a committed
  `cwd` cannot point at.
- A second sync of the same machine (the archive merge rule) and older archive forms: covered by the archive tests.
- Price overrides (`pricing.cc-cost`) and a fetched price table: the runs are `--offline`.
