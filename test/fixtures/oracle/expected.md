# Expected answers, by hand

The second derivation: every figure kind worked by hand from the fixture (README.md) and rates.md, to agree with
`derive.mjs`. Money is in dollars; a token count times a rate in $/MTok is written as "tokens × rate" and divided by
10⁶ at the end of each line. Each section names the meaning taken for the figure and where it comes from:
**documented** (docs/*.md or the pricing page), **label** (the wording in src/i18n/en.ts read literally) or
**assumed** (a reading of a label that the docs do not settle; a mismatch there may be the oracle's mistake).

## 1. Calls

Cost of a call = input × in + write 5m × w5 + write 1h × w1 + read × rd + output × out, plus $0.01 per web search
(documented: pricing page, how-it-works "Costs").

| Call | Rates | Arithmetic (millionths of a dollar) | Cost |
|---|---|---|---|
| c01 | Opus 5.5 | 3×4 + 12,000×8 + 850×20 = 12 + 96,000 + 17,000 | 0.113012 |
| c02 | Opus 5.5 | 5×4 + 1,500×8 + 12,000×0.2 + 1,240×20 = 20 + 12,000 + 2,400 + 24,800 | 0.039220 |
| c03 | Sonnet 5.5 | 40×2 + 8,000×4 + 20,000×0.1 + 2,100×10 = 80 + 32,000 + 2,000 + 21,000 | 0.055080 |
| c04 | Sonnet 5.5 | 12×2 + 2,000×4 + 28,000×0.1 + 1,600×10 = 24 + 8,000 + 2,800 + 16,000 | 0.026824 |
| c05 | Haiku 5.5, prompt 12,000 | 2,000×0.1 + 6,000×0.2 + 4,000×0.01 + 700×0.5 = 200 + 1,200 + 40 + 350 | 0.001790 |
| c06 | Haiku 5.5 | 500×0.1 + 1,000×0.2 + 9,000×0.01 + 450×0.5 = 50 + 200 + 90 + 225 | 0.000565 |
| c07 | Opus 5.5 | 10×4 + 30,000×8 + 3,000×20 = 40 + 240,000 + 60,000 | 0.300040 |
| c08 | Opus 5.5 | 8×4 + 2,000×8 + 30,000×0.2 + 2,500×20 = 32 + 16,000 + 6,000 + 50,000 | 0.072032 |
| c09 | Opus 5.5 | 6×4 + 1,000×8 + 32,000×0.2 + 1,800×20 = 24 + 8,000 + 6,400 + 36,000 | 0.050424 |
| c10 | Opus 5.5 | 4×4 + 500×8 + 33,000×0.2 + 900×20 = 16 + 4,000 + 6,600 + 18,000 | 0.028616 |
| c11 | Opus 5.5 | 20×4 + 40,000×8 + 4,000×20 = 80 + 320,000 + 80,000 | 0.400080 |
| c12 | Opus 5.5 | 15×4 + 5,000×8 + 40,000×0.2 + 3,500×20 = 60 + 40,000 + 8,000 + 70,000 | 0.118060 |
| c13 | Opus 5.5 | 12×4 + 3,000×8 + 45,000×0.2 + 2,200×20 = 48 + 24,000 + 9,000 + 44,000 | 0.077048 |
| c14 | Sonnet 5.5 | 30×2 + 50,000×4 + 2,800×10 = 60 + 200,000 + 28,000 | 0.228060 |
| c15 | Sonnet 5.5 | 10×2 + 4,000×4 + 50,000×0.1 + 1,900×10 = 20 + 16,000 + 5,000 + 19,000 | 0.040020 |
| c16 | Opus 5.5 **fast** | 50×8 + 10,000×16 + 20,000×0.4 + 1,500×40 = 400 + 160,000 + 8,000 + 60,000 | 0.228400 |
| c17 | Opus 5.5, legacy counter = 5m | 25×4 + 6,000×**5** + 30,000×0.2 + 1,100×20 = 100 + 30,000 + 6,000 + 22,000 | 0.058100 |
| c18 | Opus 5.5, the 1,350-output copy | 9×4 + 2,500×8 + 36,000×0.2 + 1,350×20 = 36 + 20,000 + 7,200 + 27,000 | 0.054236 |
| c19 | Opus 5.5, the first copy (read 38,000) | 7×4 + 1,200×8 + 38,000×0.2 + 700×20 = 28 + 9,600 + 7,600 + 14,000 (the second copy would be 31,428) | 0.031228 |
| c20 | Haiku 5.5 | 300×0.1 + 40×0.5 = 30 + 20 | 0.000050 |
| c21 | Opus 5.5 | 40×4 + 25,000×8 + 2,600×20 = 160 + 200,000 + 52,000 | 0.252160 |
| c22 | Opus 5.5 | 18×4 + 3,000×8 + 25,000×0.2 + 3,130×20 = 72 + 24,000 + 5,000 + 62,600 | 0.091672 |
| c23 | Opus 5.5, prompt 522,011 | 11×4 + 2,000×8 + 520,000×0.2 + 1,400×20 = 44 + 16,000 + 104,000 + 28,000 | 0.148044 |
| c24 | Opus 5.5 | 9×4 + 1,500×8 + 30,000×0.2 + 2,000×20 = 36 + 12,000 + 6,000 + 40,000 | 0.058036 |
| c25 | Haiku 5.5, prompt 4,000 + 6,000 + 90,000 = **100,000**: not over | 4,000×0.1 + 6,000×0.2 + 90,000×0.01 + 1,200×0.5 = 400 + 1,200 + 900 + 600 | 0.003100 |
| c26 | Haiku 5.5, prompt **100,001**: long-prompt rates | 1×0.5 + 10,000×1 + 90,000×0.05 + 900×2.5 = 0.5 + 10,000 + 4,500 + 2,250 | 0.0167505 |
| c27 | Haiku 5.5, prompt 240,000: long-prompt rates | 2,000×0.5 + 8,000×1 + 230,000×0.05 + 2,500×2.5 = 1,000 + 8,000 + 11,500 + 6,250 | 0.026750 |
| c28 | Sonnet 5.5 | 20×2 + 20,000×4 + 1,800×10 = 40 + 80,000 + 18,000 | 0.098040 |
| c29 | Sonnet 5.5 | 25×2 + 15,000×4 + 1,300×10 = 50 + 60,000 + 13,000 | 0.073050 |
| c30 | Sonnet 5.5 | 10×2 + 1,000×4 + 15,000×0.1 + 1,700×10 = 20 + 4,000 + 1,500 + 17,000 | 0.022520 |
| c31 | Sonnet 5.5 | 30×2 + 12,000×4 + 1,500×10 = 60 + 48,000 + 15,000 | 0.063060 |
| c32 | Sonnet 5.5 | 12×2 + 1,000×4 + 12,000×0.1 + 900×10 = 24 + 4,000 + 1,200 + 9,000 | 0.014224 |
| c33 | Sonnet 5.5 | 8×2 + 700×4 + 13,000×0.1 + 650×10 = 16 + 2,800 + 1,300 + 6,500 | 0.010616 |
| c34 | Sonnet 5.5 | 6×2 + 500×4 + 13,700×0.1 + 1,100×10 = 12 + 2,000 + 1,370 + 11,000 | 0.014382 |
| c35 | Opus 5.5 + 3 searches | 1,200×4 + 9,000×8 + 2,200×20 = 4,800 + 72,000 + 44,000 → 0.1208 + 3 × 0.01 | 0.150800 |
| c36 | Opus 5.5, 2 fetches unpriced | 8,000×4 + 1,000×8 + 9,000×0.2 + 900×20 = 32,000 + 8,000 + 1,800 + 18,000 | 0.059800 |
| c37 | Haiku 5.5, 5m write | 600×0.1 + 2,000×0.125 + 300×0.5 = 60 + 250 + 150 | 0.000460 |
| c38 | Sonnet 5.5 | 22×2 + 9,000×4 + 1,250×10 = 44 + 36,000 + 12,500 | 0.048544 |
| c39 | Sonnet 5.5 | 9×2 + 600×4 + 9,000×0.1 + 800×10 = 18 + 2,400 + 900 + 8,000 | 0.011318 |

Duplicates (documented: "keeps the copy with the most output tokens"; on a tie the first, per test/scan): desk has 28
assistant lines with usage and keeps 24 calls (4 duplicate lines: c18's two partials, c19's second copy, the copy of
c17 in de5c0009); laptop 15 lines, 15 calls, 0 duplicates.

## 2. Accounts

Documented (how-it-works "Accounts"): the transcript's owner record, a file without one takes its session's owner
recorded elsewhere, then the folder's login history (on a first sync it starts at the folder's earliest call with the
current login), then the stored account (none on a first sync), then the folder's current login.

- c05, c06: their subagent file has no owner record; the main file of de5c0002 has Personal's → Personal.
- c11–c13 come after Personal's owner record, c14–c15 after Work's (a call takes the owner record before it) → the
  session splits: Personal 0.595188, Work 0.268080.
- c16–c19: no owner record for de5c0005 anywhere → desk `claude`'s login, Work.
- Totals: Personal = 0.152232 (Oct 10) + 0.084259 (Oct 20) + 0.300040 + 0.151072 (Oct 24–25) + 0.595188 (Nov 2) =
  **1.282791**. Work on desk = 0.268080 + 0.371964 (Nov 9) + 0.000050 + 0.252160 + 0.091672 + 0.148044 + 0.058036 =
  **1.190006**; Work on laptop = 0.0466005 (c25–c27) + 0.098040 + 0.073050 + 0.022520 + 0.063060 + 0.014224 +
  0.010616 + 0.014382 = **0.3424925**; Work = **1.5324985**. Club = 0.1508 + 0.0598 + 0.00046 + 0.048544 + 0.011318 =
  **0.270922**.
- Grand total = 1.282791 + 1.5324985 + 0.270922 = **3.0862115**, 39 calls, 2 machines (desk 2.472797, 24 calls;
  laptop 0.6134145, 15 calls).

## 3. Days, weeks, months (documented: local midnight in the configured zone; weeks start on Monday)

- Oct 24 holds only c07 (23:30 CEST) = 0.300040; Oct 25 holds c08 (00:30 CEST), c09, c10 = 0.072032 + 0.050424 +
  0.028616 = **0.151072**, 3 calls.
- Nov 11 holds only c29 (23:40 CET) = 0.073050; c30 (00:10 CET) is Nov 12's.
- Nov 12 = c20…c24 (desk) + c30…c34 + c38, c39 (laptop) = 0.000050 + 0.252160 + 0.091672 + 0.148044 + 0.058036 +
  0.022520 + 0.063060 + 0.014224 + 0.010616 + 0.014382 + 0.048544 + 0.011318 = **0.734626**, 12 calls.
- Week of Mon Oct 19: Oct 20 + Oct 24 + Oct 25 = 0.084259 + 0.300040 + 0.151072 = **0.535371**, 8 calls.
- October = 0.152232 + 0.535371 + 0.1446405 (Oct 30) = **0.8322435**; November = 3.0862115 − 0.8322435 = **2.253968**.
- `--breakdown` rows are the same sums per day and model.

## 4. Models (documented: fast mode shows as `<model>-fast`)

- claude-opus-5-5-fast = c16 = **0.228400**, 1 call.
- claude-haiku-5-5 = c05 + c06 + c20 + c25 + c26 + c27 + c37 = 0.001790 + 0.000565 + 0.000050 + 0.003100 + 0.0167505 +
  0.026750 + 0.000460 = **0.0494655**, 7 calls. Share = 0.0494655 / 3.0862115 = **1.60%**.
- Tokens per model are sums of the calls' columns (opus-5-5 input 9,402, write 5m 6,000 (c17), write 1h 140,200, read
  880,000, output 35,370).

## 5. Projects, sessions, agents, skills, MCP (documented: project = folder name; subagent type, else `main`)

- `api` = de5c0001 + de5c0002 + de5c0004 + de5c0006 + de5c0007 + c1ab0002 = 0.152232 + 0.084259 + 0.863268 + 0.549912
  + 0.000050 + 0.059862 = **1.709583**, 18 calls, across both machines.
- Session de5c0004: 5 calls, 0.863268, first 08:40 UTC, last 12:10 UTC (210 minutes), largest prompt 54,010 (c15),
  average prompt (40,020 + 45,015 + 48,012 + 50,030 + 54,010) / 5 = **47,417.4**. Listed by its first 8 characters.
  `sessions --json` gives its first and last **day** (2026-11-02 both); the page its times (09:40 – 13:10, 3h 30m),
  from all of the session's calls whatever the filters (with Work picked it still starts at 09:40, Personal's part).
- Agents: `Explore` = c05 + c06 = **0.002355**, 2 calls; `main` = the other 37 (the background call c20 has no
  subagent type, so it is `main`).
- Skills: `code-review` = c03 = 0.055080, 1 call. MCP: `github` = c04 = 0.026824, 1 call.

## 6. Insights

- Calls 39; per call 3.0862115 / 39 = **0.0791336**; active days 10 of **34** calendar days (Oct 10 … Nov 12, today
  included; *assumed*: the range runs from the first recorded day to today).
- Prompt tokens (label "Average context", "prompt tokens came from cache"; the context of a call is its prompt, as the
  long-prompt rule counts it): input 19,087 + write 5m 8,000 + write 1h 305,000 + read 1,483,700 = 1,815,787.
  Average context = 1,815,787 / 39 = **46,558.6**; largest **522,011** (c23). Hit ratio = 1,483,700 / 1,815,787 =
  **81.7%**.
- What drives cost (label `item`): cache read 0.2171, cache write 1.82765, output 0.971245, uncached input 0.040217,
  web search 0.03 (3 searches × $0.01). Cache reads = 0.2171 / 3.0862115 = **7.0%** of cost; writes **59.2%**; the
  1-hour tier (definition confirmed: its share of the cache-write **tokens**) = 305,000 / 313,000 = **97.4%** (by cost
  it would be 1.7974 / 1.82765 = 98.3%).
- Context buckets (label: under 50K, 50K–200K, 200K–500K, 500K and over, by prompt): 33 / 4 / 1 / 1 calls (50K–200K:
  c15 54,010, c25 100,000, c26 100,001, c14 50,030; 200K–500K: c27; 500K+: c23).
- Thinking = (300 + 1,200) / 62,360 output = **2.4%**.
- Busiest weekday / hour (*assumed*: by cost, as the page's heat map): Monday; hour 09 (c11 at 08:40 UTC = 09:40 CET,
  0.400080 alone beats every other hour).
- Rate limits: 2 hits (a 5-hour limit, a weekly limit), the last on Nov 6 at 15:50 UTC.
- The same tokens on another model (*assumed*: every token at that model's ordinary rates, no fast or long-prompt
  price, web searches kept): on Sonnet 5.5 = (19,087×2 + 8,000×2.5 + 305,000×4 + 1,483,700×0.1 + 62,360×10) / 10⁶ +
  0.03 = (38,174 + 20,000 + 1,220,000 + 148,370 + 623,600) / 10⁶ + 0.03 = **2.080144**.
- Without the cache (label "reading the same input would have cost {cost} more"; *assumed*: cache reads at the call's
  input rate instead of its read rate): Opus 880,000 × (4 − 0.2) = 3.344; Sonnet 160,700 × 1.9 = 0.30533; Opus fast
  20,000 × 7.6 = 0.152; Haiku ordinary 103,000 × 0.09 = 0.00927; Haiku long-prompt 320,000 × 0.45 = 0.144 → **3.9546**.

## 7. Plans (`plan`, the Limits screen)

Definitions confirmed against cc-cost after the first run (the first two are documented: configuration.md, "the plan
multiple sets the accounts in view against their paid plans, over the days they were in use"):
- an account's days run from its first to its last day of use in view; per 30 days = its cost / those days × 30;
- the paid plans together: the sum of the paid accounts' own per-30-day figures, over the sum of their prices;
- a month's days are its calendar days between the first and the last day with usage in view (idle days between count);
- a sponsored seat's price is $0 and it has no multiple.

- October: 0.8322435 over Oct 10–31 = 22 days → per 30 days 1.134877; × Max 5x = 0.0113. November: 2.253968 over
  12 days → **5.634919**; × Pro = 0.2817, × Max 5x = 0.0563, × Team Premium = 0.0451. Hits: October 0, November 2.
- Total: 34 days, 3.0862115 → 2.723128 per 30 days.
- Work: Oct 30 – Nov 12 = 14 days, 1.5324985 / 14 × 30 = 3.283925 → / 125 = **0.026271**. Personal: Oct 10 – Nov 2 =
  24 days, 1.282791 / 24 × 30 = 1.603489 → / 100 = **0.016035**, 1 hit. Club: Nov 6 – 12 = 7 days, sponsored.
- Together: 2 paid plans, $225/month; (3.283925 + 1.603489) / 225 = 4.887414 / 225 = **0.021722**.

## 8. 5-hour windows (the rules of Task 1, see README)

UTC minutes; per account across machines; background calls count; start at the first call's minute, 300 minutes,
the next at the first call at or after the end; a rejected five_hour hit fixes its window to resetsAt − 5 h … resetsAt.
A window's cost, calls and tokens come from the hourly records (one machine, local hour, model, account): "an hour whose
calls fall on both sides of a window's start is shared between the two windows by its minutes" (how-it-works, "5-hour
windows", added with Task 1). Limit hits per window (confirmed): every rejected hit of the account inside it, the weekly
one included. A window's tokens (confirmed): input + cache writes + cache reads + output.

| Account | Window (local) | Calls | Cost |
|---|---|---|---|
| Personal | Oct 10 12:15 – 17:15 | c01 c02 | 0.152232 |
| Personal | Oct 20 10:05 – 15:05 | c03–c06 | 0.084259 |
| Personal | Oct 24 23:30 CEST – Oct 25 03:30 CET (5 hours across the DST change) | c07–c10 | 0.451112 |
| Personal | Nov 2 09:00 – 14:00 (from the hit's resetsAt 13:00 UTC; the calls alone give 09:40 – 14:40) | c11–c13 | 0.595188 |
| Work | Oct 30 10:00 – 15:00 | c25–c28 | 0.1446405 |
| Work | Nov 2 12:45 – 17:45 | c14 c15 | 0.268080 |
| Club | Nov 6 16:00 – 21:00 | c35–c37 | 0.211060 |
| Work | Nov 9 14:00 – 19:00 | c16–c19 | 0.371964 |
| Work | Nov 11 23:40 – Nov 12 04:40 | c29 c30 | 0.095570 |
| Work | Nov 12 08:52 – 13:52 (c20 at 07:52:10 UTC opens it) | c20 c21 c22 c31 c23, half of laptop's 13:00 hour | 0.567406 |
| Work | Nov 12 13:52 – 18:52, **open, 3h 32m left** (c33 at 12:52:30 UTC is the minute the last one ended) | half of laptop's 13:00 hour, c24 c34 | 0.084838 |
| Club | Nov 12 14:05 – 19:05, **open, 3h 45m left** | c38 c39 | 0.059862 |

Laptop's Sonnet record for local hour 13 on Nov 12 holds c32 (minute 12:30 UTC) and c33 (minute 12:52 UTC), one active
minute on each side of 12:52, so each window takes half of it: (0.014224 + 0.010616) / 2 = 0.012420, one call each.
Desk's Opus record for the same hour holds only c24 (12:55), all in the second window. Work's 08:52 window = 0.000050 +
0.252160 + 0.091672 + 0.063060 + 0.148044 + 0.012420 = **0.567406** (by the calls' own minutes it would be 0.569210).
Its open window = 0.012420 + 0.058036 + 0.014382 = **0.084838**; 18:52 − 15:20 = 3 h 32 m. Without the background call
the window would start at 08:05 UTC and c33 would not open a new one.

## 9. The page (labels in src/i18n/en.ts `dash`)

Periods count calendar days up to today, today included (label "7 days", "30 days", "This month"; how-it-works: "The
dashboard counts its periods and ranges in the browser's time zone"):

| Period | Days | Total | Calls | Active days |
|---|---|---|---|---|
| Today | Nov 12 | 0.734626 | 12 | 1 |
| 7 days | Nov 6 – 12 | 1.390700 | 20 | 4 |
| 30 days | Oct 14 – Nov 12 | 2.9339795 | 37 | 9 |
| This month | Nov 1 – 12 | 2.253968 | 25 | 5 |
| All | Oct 10 – Nov 12 (34) | 3.0862115 | 39 | 10 |

30 days = all − Oct 10 = 3.0862115 − 0.152232 = 2.9339795.

- Daily average (definition confirmed: total / the days from the period's start, or from the first day the filters keep
  when later, to today): 30 days 2.9339795 / 30 = **0.0977993**; Work picked: from Oct 30, 1.5324985 / 14 = 0.109464.
- Per workday (definition confirmed: the weekdays' cost / the weekdays): Oct 14 (Wed) … Nov 12 (Thu) has 22 weekdays
  costing 2.4828675 → **0.112858**. (First reading: total / weekdays = 0.133363.)
- Active days: 9 of **24** calendar days (definition confirmed: from the first to the last day with usage, Oct 20 – Nov
  12, as the terminal's insights count them).
- Month-end estimate (adopted after the first run, cc-cost 6b51042): this calendar month's cost so far, with the same
  filters, plus the period's daily pace × the days of the month after today (18: Nov 13 – 30); shown for every period
  that ends today, All included. 30 days: 2.253968 + 0.0977993 × 18 = 2.253968 + 1.7603874 = **4.014355**; This month:
  2.253968 + 0.1878307 × 18 = **5.634920**; All: 2.253968 + (3.0862115 / 34 = 0.0907709) × 18 = **3.887844**; Work picked:
  November 1.5324985 − 0.1446405 (Oct 30) = 1.387858, + (1.5324985 / 14 = 0.1094642) × 18 = **3.358213**; opus filter:
  November's Opus calls 1.727664 + (2.178776 / 30 = 0.0726259) × 18 = **3.034930**.
- Against the days before (definition confirmed: the same span just before the period, only when the record covers all
  of it): 30 days would compare with Sep 14 – Oct 13, before the first record (Oct 10), so "nothing recorded to compare
  with"; This month against Oct 20 – 31 = 0.084259 + 0.300040 + 0.151072 + 0.1446405 = 0.6800115 → **+231.5%**.
- Cost per call (label "{cost} per call"): 30 days 2.9339795 / 37 = 0.0792968.
- Cache breakdown (label `dash`: Cache read, Cache write, Output, Uncached input, Web search): each token type's cost
  and share of the total, as in §6, for the period.
- Plan multiple (label "Over 30 days at this pace, the API equivalent is {x}× what you pay"): as §7 over the period's
  calls: 30 days, Personal Oct 20 – Nov 2 (14 days) 1.130559 → 2.422626, Work 14 days → 3.283925; (2.422626 +
  3.283925) / 225 = **0.025362**.
- Daily chart: one bar per day of the period, the day's total; split by model, account, project or machine, each
  part the day's sum for it (§3).
- Tables: §4, §5 restricted to the period; share = cost / the period's total.
- Sidebar account cards: the account's cost in the period, its share of the period's total, its multiple as §7: 30 days,
  Personal 1.130559 (38.5%, 0.0242×), Work 1.5324985 (52.2%, 0.0263×), Club 0.270922 (9.2%, sponsored).
- Right now: Work 3h 32m left, 0.084838 in the block; Club 3h 45m left, 0.059862.
- Today's blocks (confirmed: the windows that overlap today's local day): Work 23:40 (yesterday) – 04:40, 08:52 – 13:52,
  13:52 – 18:52 (open); Club 14:05 – 19:05 (open).
- Busiest hours (label "Cost by weekday and hour"): 30 days, the costliest cell is Monday 09 (c11, 0.400080); then
  Monday 14 (c16 c17 c18 = 0.228400 + 0.058100 + 0.054236 = 0.340736), Saturday 23 (c07, 0.300040).
- Limit hits, newest first: 30 days, Club's weekly limit on Nov 6 at 16:50 CET on laptop, Personal's 5-hour limit on
  Nov 2 at 12:30 CET on desk.
- Calls by context size (Sessions screen): calls exact (33 / 4 / 1 / 1); the cost per size is cc-cost's documented
  estimate, each archived row whole in the bucket of its mean context, so c23's 522,011-token call sits in a row averaging
  151,645 and the 500K+ bucket shows "1 call, 0.0% of the cost" (72.0 / 28.0 / 0.0 / 0.0); by call it would be 85.0 /
  9.3 / 0.9 / 4.8.
- Data card: last sync today 15:00 (laptop's), desk 14:10; records cover Oct 10 – Nov 12.
- Account Work picked, 30 days: 1.5324985, 21 calls; the pace from its first day, Oct 30 (14 days); its multiple against
  Team Premium alone: 1.5324985 / 14 × 30 / 125 = 0.026271.
- Model filter `opus`, 30 days: every Opus 5.5 call and the fast one minus c01 c02 (Oct 10): 2.102608 + 0.228400 −
  0.152232 = **2.178776**, 17 calls.

## 10. Limit resets and whole calls (`resets/`, a second, small fixture)

The rules (docs/how-it-works.md "5-hour windows", and the review of 2026-12-31):
- a rejected five_hour hit makes the window [resetsAt − 5 h, resetsAt), even with no call in it (its event time must lie
  inside); an earlier window that would overlap it is cut at resetsAt − 5 h; each call goes by its minute to the window
  holding it; the next window opens at the first call at or after a window's end;
- an hourly record whose minutes fall in two windows is shared by its minutes: each window takes the exact minute share
  of its cost, and whole calls and tokens: the minute shares rounded down, the units left over going to the larger
  remainder, so the two parts add up to the record's totals.

Setting: one machine `solo`, folder `claude`, one account "Solo" (Max 5x; login ids …164 / …180), Europe/Berlin (CET,
UTC+1 on these days), synced once at 2026-11-20 18:45 UTC, reports at **2026-11-20 19:00 UTC = 20:00 CET**. Every call is
Sonnet 5.5 (2 / 2.50 / 4 / 0.10 / 10), cache writes 1 h. Times below are local.

| Call | When | Input, write 1h, read, output | Arithmetic (millionths of $) | Cost | Tokens |
|---|---|---|---|---|---|
| r01 | Nov 18 10:00 | 10, 4,000, 0, 500 | 20 + 16,000 + 5,000 | 0.021020 | 4,510 |
| r02 | Nov 18 23:30 | 20, 3,000, 5,000, 700 | 40 + 12,000 + 500 + 7,000 | 0.019540 | 8,720 |
| r03 | Nov 19 09:20 | 30, 6,000, 0, 900 | 60 + 24,000 + 9,000 | 0.033060 | 6,930 |
| r04 | Nov 19 14:05:00 | 5, 1,000, 6,000, 300 | 10 + 4,000 + 600 + 3,000 | 0.007610 | 7,305 |
| r05 | Nov 19 14:05:40 | 7, 500, 7,000, 450 | 14 + 2,000 + 700 + 4,500 | 0.007214 | 7,957 |
| r06 | Nov 19 14:30 | 4, 800, 7,500, 620 | 8 + 3,200 + 750 + 6,200 | 0.010158 | 8,924 |
| r07 | Nov 19 14:40 | 6, 300, 8,300, 380 | 12 + 1,200 + 830 + 3,800 | 0.005842 | 8,986 |
| r08 | Nov 20 08:55 | 12, 5,000, 0, 800 | 24 + 20,000 + 8,000 | 0.028024 | 5,812 |
| r09 | Nov 20 11:00 | 9, 700, 5,000, 1,100 | 18 + 2,800 + 500 + 11,000 | 0.014318 | 6,809 |
| r10 | Nov 20 18:30 | 15, 2,500, 0, 600 | 30 + 10,000 + 6,000 | 0.016030 | 3,115 |

Hits: Nov 18 20:10 with resetsAt 22:00; Nov 20 13:00 with resetsAt 15:00.

- **A reset with no call in its window.** Nov 18: r01 opens 10:00 – 15:00. The hit at 20:10 resets at 22:00, so its window
  is 17:00 – 22:00, holding no call (0 calls, $0, 0 tokens, 1 hit). r02 at 23:30 is the first call after it: 23:30 –
  04:30.
- **Shared hour, uneven.** Nov 19: r03 opens 09:20 – 14:20. Local hour 14's record holds r04 and r05 (minute 14:05), r06
  (14:30) and r07 (14:40): minutes {05, 30, 40}. r06 at 14:30 is the first call after 14:20, so the next window is 14:30 –
  19:30; minute 05 falls in the first window, 30 and 40 in the second: shares 1/3 and 2/3. The record: 4 calls, 33,172
  tokens, 0.030824.
  - calls 4/3 = 1.333 and 8/3 = 2.667 → 1 and 2, one left over → to 0.667: **1 and 3** (by their own minutes r04 and r05
    would be 2 and 2);
  - tokens 11,057.33 and 22,114.67 → 11,057 and 22,114, one left over → **11,057 and 22,115**;
  - cost 0.030824 / 3 = 0.0102747 and 0.0205493.
  - First window: r03 + its share = 0.033060 + 0.0102747 = **0.0433347**, 1 + 1 = **2 calls**, 6,930 + 11,057 = **17,987
    tokens**. Second: **0.0205493**, **3 calls**, **22,115 tokens**.
- **A reset that cuts an earlier window.** Nov 20: r08 at 08:55 would open 08:55 – 13:55, holding r09 and the hit at
  13:00. The hit resets at 15:00, so its window is **10:00 – 15:00** (r09: 0.014318, 1 call, 6,809 tokens, 1 hit), and the
  window r08 opened is cut at 10:00: **08:55 – 10:00** (r08: 0.028024, 1 call, 5,812 tokens). The first call at or after
  15:00 is r10: **18:30 – 23:30**, open at 20:00 with **3h 30m** left, 0.016030.

| Window | Calls | Tokens | Cost | Hits | State |
|---|---|---|---|---|---|
| Nov 18 10:00 – 15:00 | 1 | 4,510 | 0.021020 | 0 | |
| Nov 18 17:00 – 22:00 | 0 | 0 | 0 | 1 | |
| Nov 18 23:30 – Nov 19 04:30 | 1 | 8,720 | 0.019540 | 0 | |
| Nov 19 09:20 – 14:20 | 2 | 17,987 | 0.0433347 | 0 | |
| Nov 19 14:30 – 19:30 | 3 | 22,115 | 0.0205493 | 0 | |
| Nov 20 08:55 – 10:00 | 1 | 5,812 | 0.028024 | 0 | |
| Nov 20 10:00 – 15:00 | 1 | 6,809 | 0.014318 | 1 | |
| Nov 20 18:30 – 23:30 | 1 | 3,115 | 0.016030 | 0 | active, 3h 30m left |

The page on Nov 20: today's lane for Solo holds 08:55–10:00 ($0.03, 1 call), 10:00–15:00 ($0.01, 1 call, 1 limit hit) and
18:30–23:30 ($0.02, 1 call, open); "Right now": Solo, 3h 30m left, $0.02 in this block.

The main fixture under the same rules: Work's shared hour on Nov 12 (laptop's 13:00 record: c32 at minute 12:30 UTC, c33 at
12:52) splits 1/2 and 1/2: 1 call each, 28,270 / 2 = 14,135 tokens each, cost exact halves: unchanged. Personal's Nov 2
window (09:00 – 14:00 from its hit) holds all of c11–c13, which come after its start: unchanged.

### 10.1 One limit hit seen by two machines

docs/how-it-works.md ("retries within one limit period count once") and the owner's rule: a limit period is the account,
the limit type and its reset time, whichever machine recorded it. A second machine, `solo-two` (folder `claude`, logged in
to Solo, synced at 18:50 UTC), has one call and records the Nov 20 hit again:

| Call | When | Input, write 1h, read, output | Arithmetic | Cost | Tokens |
|---|---|---|---|---|---|
| r11 | Nov 20 11:30, on solo-two | 11, 900, 4,000, 750 | 22 + 3,600 + 400 + 7,500 | 0.011522 | 5,661 |

Its hit at 13:02 local has solo's resetsAt (15:00), so it is the same limit period: counted once, at its first event
(13:00, on solo).
- The 10:00 – 15:00 window: r09 + r11 = 0.014318 + 0.011522 = **0.025840**, **2 calls**, 6,809 + 5,661 = **12,470
  tokens**, **1 hit** (not 2). Every other window as above.
- Limit hits in all: **2** (Nov 18 20:10 on solo, Nov 20 13:00 on solo), both 5-hour limits: in `insights`
  (rateLimitHits.total 2), `plan` (November 2, total 2; Solo 2) and the Limits screen's list (newest first: Nov 20 13:00
  solo, Nov 18 20:10 solo).
