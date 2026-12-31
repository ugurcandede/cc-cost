# How it works

## Per run

1. Finds every `*.jsonl` transcript under `~/.claude/projects` (or each `claudeDirs` folder, or `CLAUDE_CONFIG_DIR`), subagent
   transcripts included.
2. Reads the assistant messages that carry a `usage` block, and the rate-limit events. Message content
   is never parsed beyond that.
3. Removes duplicates (below) and sums the tokens per day, project, session, model and attribution.
4. Merges the result into this machine's snapshot in the data folder (see [the archive](#the-archive)),
   one file per month, so only the months that changed are written. With `remote` set, the data folder is
   the one on the server, read and written over SSH in memory.
5. Reads every machine's snapshot, prices it and prints the report. `dashboard.html` in the same folder
   is a static page that reads those files itself when opened, from the folder or from a web server, and
   prices them with the same code as the terminal; a machine writes it only when its cc-cost is newer than
   the one the page came from. The page keeps its own choices (the period, the filters, the account, the
   chart's split, the sessions' order, the theme, the language) in the browser, never in the data folder.

## Costs

Each token type has its own rate. For Claude Opus 5:

| Tokens | $ / million | |
|---|---|---|
| Uncached input | 5 | |
| Cache write, 5 minutes | 6.25 | 1.25 × input |
| Cache write, 1 hour | 10 | 2 × input; Claude Code writes this tier |
| Cache read | 0.50 | 0.1 × input (0.025 × on Claude Fable 5.1) |
| Output | 25 | |

On top of tokens, web searches cost $10 per 1,000. Fast-mode calls (`usage.speed == "fast"`) use the
fast rates, with the cache multipliers applied to them, and appear as `<model>-fast`.

Some models charge more for long prompts: a call whose prompt (input, cache reads and cache writes
together) is over a threshold pays higher rates for all of its tokens. Today that is Claude Haiku 5.5 over
100,000 tokens. cc-cost records those calls apart, per threshold, and prices them at the higher rates; it
follows whatever tiers the pricing page lists, for any model. Days archived before a model gained a tier
keep its ordinary price.

The result is what the same tokens would cost on the API at list price. It is not a bill: a subscription
isn't charged per token.

### Prices

Prices are read from `https://platform.claude.com/docs/en/about-claude/pricing.md`, the official page in
Markdown. Each machine keeps the table it read last in its own `machines/<machine>/prices.cc-cost`; every
reader, the dashboard included, takes the newest table among all machines' files, so they all price with the
same one, and a machine fetches the page only when that table is a day old, or when asked with
`cc-cost pricing --refresh`. The model table, the fast-mode table and the long-prompt tiers are parsed; a
page that yields fewer than five models, or a tier in a wording cc-cost does not know, is treated as
unrecognized rather than half-used. If the page can't be fetched or parsed, the stored table is used, then
the one shipped with the package, and the output says which. Your own prices in `pricing.cc-cost` go on top
(see [configuration.md](configuration.md#price-overrides)).

Models retired from the page keep the prices shipped with the package, so old usage stays priced.
Today's prices apply to all history.

## Duplicates

The same API call can appear several times:

- **Resume and compaction** copy earlier messages into a new transcript file.
- **Streaming** writes one line per content block of a message, and `output_tokens` keeps growing until
  the last one.

cc-cost identifies a call by its message id and request id and keeps the copy with the most output
tokens. Without this, totals come out about twice as high; keeping the first copy instead of the most
complete one undercounts output by around 6%.

## Days, projects, attribution

- A day ends at local midnight in the configured time zone. The dashboard counts its periods and ranges
  in the browser's time zone, as `--since` and `--until` do in the terminal's.
- A project is the git repository the session's working directory belongs to. Sessions often `cd` into
  subfolders; they still count for the repository. A worktree counts for its main repository. A folder
  that has been deleted resolves through its nearest remaining parent; without a repository, the folder
  name is used.
- Subagent calls are grouped by subagent type (`Explore`, `general-purpose`, …); everything else is
  `main`. Skill and MCP attribution come from the fields Claude Code writes on each call.

## Accounts

cc-cost tags each call with a hash of its login's account and organization ids, so one account adds up
across machines and folders, and two accounts on one machine stay apart. The login of a call comes from,
in this order:

1. the login Claude Code records in the session's transcript; a transcript without one (a subagent's)
   takes the one recorded for the same session elsewhere;
2. the folder's login at the time of the call, from the history of logins this machine keeps;
3. the account this machine's archive already holds for the session;
4. the login of the folder (`.claude.json`) at the time of the scan.

So logging a folder in to another account does not move its earlier sessions to it, and a session that
goes on after the switch (logging in to the other account when a limit is hit) splits between the two. The
plan read from `.claude.json` applies to the folder's current login only. Rate-limit events and 5-hour
blocks are per account.

The history of logins is kept in the machine's header, per Claude Code folder, the last 500 changes. A folder
goes by its name and a short hash of its path, so two folders of one name stay apart and a folder keeps its
history whatever other folders are read (the path itself never leaves the machine). Moving the data to another
place, or two copies of a machine's data meeting there, joins both histories. Each sync reads the folder's
login; when it differs from the last one recorded, the new one is recorded from the folder's earliest call
since the sync before (from the time of the sync when there is none). So the history sees a switch only at a
sync: logging in to another account and back between two syncs is invisible, and calls made before the switch
but after the last sync count for the new login. The history starts with cc-cost 3's first sync on the
machine and keeps the newest 500 entries per folder; a call from before its oldest entry keeps the rules after
it, which give the folder's current login when the archive holds nothing for the session (often wrong after a
switch). A folder without a login (an API key) starts no history. A cc-cost 3 older than this one, syncing the
same machine, would drop the history from the header.

## 5-hour windows

Claude's usage limits reset in 5-hour windows, per account. cc-cost finds them from the calls: the first
call opens a window, it closes exactly 5 hours later, and the first call at or after that opens the next.
Each hour in the archive keeps the minutes in which it had calls (in UTC, so a clock change moves
nothing), and an account's windows come from its calls on every machine, whatever the filters; the
filters choose only which windows are shown and what they add up. A window with none of the calls the
filters keep is not shown; a window with a limit hit and no call at all is shown for its hit. An hour
whose calls fall on both sides of a window's start is shared between the two windows by its minutes: its
cost as the minutes fall, its calls and tokens in whole numbers.

The windows are estimated from your calls to within a few minutes; a limit hit gives the exact reset
time. A transcript records when each response was written, and Claude starts a window at the request, a
moment earlier, so a computed window can start (and end) a few minutes late. A rejected 5-hour limit
carries the time Claude resets it: its window ends then and began 5 hours before (a window an earlier
call opened ends where it begins), even with no call recorded around it (usage on claude.ai shares the
same limits but leaves no transcript). Hours synced before cc-cost 3 have no minutes and count from the
top of their hour.

## The archive

Claude Code deletes transcripts after `cleanupPeriodDays` (30 by default; cc-cost reads the setting).
cc-cost's snapshots keep the numbers after that, so history grows past the cleanup window.

A machine's snapshot is a header, `machines/<machine>.cc-cost` (id, time zone, accounts, the history of
logins, whether the data folder held `pricing.cc-cost` at its last sync, the list of months), and one file per month, `machines/<machine>/<YYYY-MM>.cc-cost`, with that month's days, hours,
sessions and rate-limit events. A month older than the cleanup window never changes again, so its file is
written once and a sync writes one or two files. `machines/index.cc-cost` lists the machines, since a page
cannot list a folder.

A new scan replaces a stored day only when that day is inside the cleanup window, where all of its
transcripts must still exist. An older day may be only partly on disk: its short sessions deleted, a
long session reaching into it still there. Such a day only fills a gap; it never overwrites the stored
one. Days no longer on disk are kept as they are.

The condition is running cc-cost on each machine at least once per cleanup period; the daily schedule
does.

### The file format

Every file cc-cost writes into the data folder ends in `.cc-cost` and looks like this:

```
ccCost("machines/work-pc/2026-12",
{
"rows":[
{"d":"2026-12-08","p":"api","s":"1112951f-…","m":"claude-opus-5-5","t":[162,0,125680,…]},
…
]
});
```

The first line names the file's own path; the rest is JSON, one record per line, so a file reads and
diffs like JSON Lines. The dashboard loads each file with a `<script>` tag, which works from `file://`
where reading a file does not; the terminal reads the same text as data and never runs it. Only
`JSON.stringify` output is written inside the call, so no project or machine name can become code. A file
whose first line names another path (copied or renamed by hand) is ignored and named.

The extension is made up on purpose: on Windows a `.js` file runs when double-clicked, and scanners and
some sync tools block `.js`. A web server that sends `X-Content-Type-Options: nosniff` makes browsers refuse
a script of an unknown type; have it serve `.cc-cost` as `text/javascript` (nginx:
`location ~ \.cc-cost$ { default_type text/javascript; }`). The page says so when a data file fails to load
over HTTP.

### Machines

A machine is known by its name and by an id kept in its `config.json` and in its header. A sync that finds
its name's header carrying another id stops: two machines would be writing one name. Renames, `forget` and
how the name is chosen are in [configuration.md](configuration.md#machine-names).

### From cc-cost 2

On its first cc-cost 3 sync, a machine converts its own files of every earlier form (the cc-cost 2
`.json` header and months, a 1.x single file, the original script's files): it writes the `.cc-cost`
files, reads them back and compares them with what it meant to write, copies the old files into
`backup/<date>/` under their own paths and reads that copy back, and only then removes the old files. It
never converts another machine's files. Until a machine has converted, the terminal still reads its old
files; the dashboard cannot, and names it in a notice instead. `backup/` is never read by reports; delete
it once every machine runs cc-cost 3 (`cc-cost doctor` reminds you).

## What it can't see

- **Cloud sessions.** Claude Code on the web runs in Anthropic's environment and doesn't write
  transcripts to your machine. A session teleported to your terminal is counted from then on.
- **Background calls.** Calls Claude Code makes by itself, such as titles and summaries (usually Haiku),
  aren't in the transcripts. In testing they came to a few cents a month.
- **US-only inference** (`inference_geo: "us"`, 1.1 ×): Claude Code transcripts record the field as
  `not_available`.
- **Plan limits.** Anthropic doesn't publish them in tokens, so no tool can say which plan would have
  been enough. The rate-limit hits in your transcripts are the direct signal, and `plan` shows them;
  retries within one limit period count once.
- **Repricing on another model** (`insights`, "the same tokens on …") uses the same token counts. Models
  with a different tokenizer would count the same text differently, so treat it as a rough comparison.

## Accuracy

Every rule on this page (deduplication, cache tiers, fast mode, web searches, day boundaries, the
archive merge) has a test in `test/`. Claude Code's own per-session `cost-state` records come out lower;
they appear to cover only the current process, which starts over when a session is resumed.
