# CLI reference

## Commands

```bash
cc-cost                          # sync this machine, print a summary
cc-cost sync                     # sync, print nothing else

cc-cost daily                    # cost per day
cc-cost weekly                   # cost per week, weeks start on Monday
cc-cost monthly                  # cost per month
cc-cost daily --breakdown        # per-model rows under each period

cc-cost models                   # cost per model; fast mode shows as <model>-fast
cc-cost machines                 # cost per machine; under one used by several accounts, each account's part
cc-cost accounts                 # cost per Claude account
cc-cost accounts --by-machine    # a row per machine and account
cc-cost projects                 # cost per git repository
cc-cost sessions                 # most expensive sessions (20 by default)
cc-cost agents                   # main thread vs each subagent type
cc-cost skills                   # calls Claude Code attributes to a skill
cc-cost mcp                      # calls Claude Code attributes to an MCP server

cc-cost insights                 # overview, cache, context size, attribution, models, busiest times, limits
cc-cost plan                     # per month: API equivalent, per-30-day rate, × each plan, limit hits; then per
                                 # account against its own plan, and all of them against the paid plans together
cc-cost blocks                   # 5-hour windows, the active one with time left; one timeline per account

cc-cost report                   # open the dashboard (dashboard.html in the data folder) in the browser; with an
                                 # SSH server, serve the page and the data from memory while the page is open
cc-cost report --serve           # the same, from memory, for a browser that may not read the data folder
cc-cost report --no-open         # print the path or the address instead of opening the browser
cc-cost report --keep            # serve it from memory until stopped (Ctrl-C), at an address that stays
cc-cost pricing                  # prices in use and their source
cc-cost pricing --refresh        # fetch the pricing page now

cc-cost setup                    # interactive first-time setup
cc-cost setup --yes              # no questions: the first synced folder found, the plans found in the logins
cc-cost setup --sync-dir <path>  # skip the folder question
cc-cost setup --no-schedule      # don't schedule the daily run
cc-cost setup --no-hook          # don't add the SessionEnd hook
cc-cost setup --remove           # remove the schedule and the hook (asks first in a terminal)

cc-cost status                   # settings, machines and their last update, schedule, hook, prices, statistics on or off
cc-cost doctor                   # what is wrong with the schedule, the hook and the data folder, and what to do
cc-cost forget <machine>         # remove another machine's data from the data folder (asks first)
cc-cost forget <machine> --yes   # the same without asking; needed without a terminal
cc-cost update                   # update to the latest version with the package manager that installed it
cc-cost config                   # settings menu in a terminal; prints them with --json or without one
cc-cost config --json            # current settings as JSON
cc-cost config set <key> <value> # change one; see configuration.md
cc-cost config set machine <name> # rename this machine; its files in the data folder move to the new name
cc-cost config set syncDir <path> # a new data folder; this machine's data is copied there (--no-move: not)
cc-cost config set reportPort <n> # the port of report --keep (47210 by default)
cc-cost config set analytics false # no anonymous statistics (DO_NOT_TRACK=1 does the same)
```

`cc-cost`, `sync`, `setup` and `report` write the page into the data folder when it is missing, comes from
cc-cost 2, or comes from an older cc-cost 3. With an SSH server, or `--serve`, `report` writes nothing on this
computer: it serves the page and the data on 127.0.0.1 under a random path for as long as the page is open (it
checks in every 5 seconds), and exits about 2 seconds after its tab is closed, 70 seconds after the page last
checked in, or after 30 seconds if no browser came. A frozen or sleeping tab sends no heartbeat, so the server
may end; the open page keeps its data. A reload after that gets the browser's own error page: run `report`
again, or use `report --keep`.

`report --keep` serves the same way, folder or server, until you stop it (Ctrl-C), with no timers: the page
checks nothing in. Its address stays the same between runs, so it can be bookmarked: the port is the
`reportPort` setting (47210 by default), and the path a random key made on the first run and kept in the
config as `reportToken` (shown once when `report --keep` starts, in its address; never by `config`, `status` or
`doctor`; `config set reportToken ""` makes a new one on the next run). The
key is what keeps other web pages from reading the data through the browser, so keep the address to
yourself. Each page load reads the data again (on a server, one ssh call), so a reload shows what the
machines have synced since; a read that fails shows its message and the server goes on. Requests that name
another host than `127.0.0.1` or `localhost` are refused. A port in use is said with how to choose another.

`config set syncDir` and `config set remote` move this machine's data to the new place (see
[configuration.md](configuration.md#settings)); `--no-move` only changes the setting.

On Windows, when Task Scheduler does not answer the check within 5 seconds, `status` shows the schedule as
`? unknown: the scheduler did not answer in time` and `status --json` gives `"schedule": null` (otherwise `true`
or `false`); `doctor` then notes that the schedule could not be checked (`scheduleUnknown` in `--json`) instead
of saying there is none, and `setup --remove` still deletes the task.

`doctor` changes nothing. It checks that the schedule and the hook start a Node and a cc-cost that exist and
are cc-cost 3, and notes a computer with no schedule once setup has run (declined, or no scheduler); that no
two machines hold the same sessions (one machine counted under two names); that every machine is in the
cc-cost 3 form, and that no cc-cost 2 copy still writes a converted machine's old files; that no file is damaged or a copy, such as a sync service's conflicted copy (see
[configuration.md](configuration.md#the-shared-folder)); that every model has a price; and whether
`backup/`, and 2.0's `machines/index.json` and `pricing.json`, can go. The findings are grouped (this
computer, machines, data folder, prices), one entry per machine, each with what to do after the arrow; ✗ is
a problem, `!` and `i` are notes:

```
cc-cost doctor · 2 problems, 4 notes

This Mac
  ✗ The daily schedule runs cc-cost 2.0.0
      ~/.nvm/versions/node/v25.9.0/lib/node_modules/@ugurcandede/cc-cost
      → cc-cost setup, then with Node v25.9.0 active: npm uninstall -g @ugurcandede/cc-cost (the 2.0 copy)
  ✗ The SessionEnd hook runs cc-cost 2.0.0
      ~/.claude/settings.json
      → cc-cost setup (fixes both)

Machines
  ! 10.0.0.12 — still in the 2.0 form, last update 30 Oct 21:27,
      and holds 24 sessions macbook.local also has (counted twice)
      → cc-cost forget 10.0.0.12
  ! work-pc — still in the 2.0 form, last update today 13:32
      → run cc-cost 3 on work-pc once, or if it will never sync again: cc-cost forget work-pc

Data folder
  ! 5 conflicted copies of pricing.json, made by the sync service
      pricing (work-pc's conflicted copy 2026-11-04).json  … and 4 more
      → compare with pricing.json, then delete them
  i backup/ keeps the 2.0 files from the conversion (20 Dec, 81 KB)
      → delete it once every machine runs cc-cost 3
```

`doctor --json` lists one object per check, with the entry's `group`, `level`, `title` and `action`.

`forget` removes a machine's files: its header in either form (`machines/<machine>.cc-cost`,
`machines/<machine>.json`), everything in `machines/<machine>/` (its months in either form and its
`prices.cc-cost`), and the original script's files in the root that belong to it; then it takes the machine
out of `machines/index.cc-cost`. It is the one command that touches another machine's files, and only the
one named. It refuses this machine's own name, which the next sync would bring back.

## Exit codes

| Code | When |
|---|---|
| 0 | The command did its work; also when `doctor` has findings, when a question is cancelled, and when a sync is skipped because another one, or a rename, is running |
| 1 | An unknown command or option, a bad value, a config file that does not read, a problem in the data folder (a damaged file, a name another machine uses), a server that cannot be reached |

## Filters

Every report accepts them; each takes a comma-separated list or can be repeated.

| Flag | Keeps |
|---|---|
| `--since <YYYY-MM-DD>` | Days from this date |
| `--until <YYYY-MM-DD>` | Days up to this date, inclusive |
| `--last <n>` | The last n calendar days, today included |
| `--machine <name>` | Machines whose name contains it |
| `--account <name>` | Claude accounts whose name (given in setup, else the folder's) contains it |
| `--project <name>` | Projects whose name contains it |
| `--model <name>` | Models whose id contains it: `opus`, `fable-5-1`, `fast` |
| `--session <id>` | Sessions whose id starts with it |
| `--agent <name>` | `main`, or a subagent type such as `Explore` |
| `--skill <name>` | Calls attributed to these skills |
| `--mcp <name>` | Calls attributed to these MCP servers |

`blocks` works on hourly data, which has no project, session or attribution; those filters are ignored
there with a note on stderr. The windows themselves are found from all of an account's calls on every
machine, to the minute; the filters choose only which windows are listed and what they add up (see
[5-hour windows](how-it-works.md#5-hour-windows)). With `--json`, each window also has `start` and `end`
as local `YYYY-MM-DD HH:MM`.

## Output

| Flag | Effect |
|---|---|
| `--json` | JSON on every command |
| `--csv` | CSV for table commands (periods, dimensions, `plan`, `blocks`); raw numbers, no totals row |
| `--by-machine` | `accounts`: a row per machine and account |
| `--limit <n>` | Rows in `sessions`, `projects`, `blocks` (default 20) and any other dimension |
| `--lang <en\|tr>` | Language of the terminal output; the dashboard follows the browser's language and the choice made in the page |
| `--tz <zone>` | IANA time zone for day boundaries, e.g. `Europe/Istanbul` |
| `--no-color` | Plain text; also off when output isn't a terminal or `NO_COLOR` is set |
| `--no-sync` | Report from the stored snapshots without scanning transcripts |
| `--offline` | Don't fetch prices, check for a new version or send the [anonymous statistics](configuration.md#anonymous-statistics); use the stored or bundled price table |
| `--quiet` | Print nothing on success; for schedulers and hooks |
| `--sync-dir <path>` | Data folder for this run, instead of the configured folder or the server |
| `-h`, `--help` / `-v`, `--version` | |

## Examples

```bash
cc-cost daily --last 14 --breakdown
cc-cost projects --machine macbook --since 2026-09-01
cc-cost sessions --project api --limit 5 --json
cc-cost monthly --csv > usage.csv
cc-cost insights --model fable
cc-cost plan --account work
cc-cost blocks --last 2
```
