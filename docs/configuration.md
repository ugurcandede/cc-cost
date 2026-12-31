# Configuration

## Settings

`cc-cost config` opens a menu to change them in a terminal, and prints them with `--json` or without
a terminal; `cc-cost config set <key> <value>` changes one. The file is
`%APPDATA%\cc-cost\config.json` on Windows and `$XDG_CONFIG_HOME/cc-cost/config.json`
(`~/.config/cc-cost/config.json`) elsewhere.

| Key | Default | Meaning |
|---|---|---|
| `syncDir` | `<config dir>/data` | The folder shared between machines. With the default, only this machine is counted; with `remote`, the data is on the server instead |
| `machine` | hostname | Name this machine appears under; fixed on the first sync, see [machine names](#machine-names) |
| `lang` | `en` | Interface language: `en` or `tr` |
| `timezone` | system zone | IANA zone that decides where one day ends |
| `plan` | `max5x` | Plan for usage that belongs to no account (synced before accounts were told apart); each account has its own, below |
| `anonymizeProjects` | `false` | `true` stores a hash of each project name instead of the name |
| `pricing` | | Price overrides of cc-cost 1.x; copied into `pricing.cc-cost` in the data folder when this machine converts, if there is none yet; see [below](#price-overrides) |
| `remote` | | `user@host:path` of a server that keeps the data, reached over SSH; see [below](#your-own-server-over-ssh-raspberry-pi-home-server-vps) |
| `claudeDirs` | `~/.claude`, `~/.config/claude` | Claude Code data folders to read, one per account; comma-separated with `config set`. Overrides `CLAUDE_CONFIG_DIR` |
| `accounts` | | Name, plan and price per Claude account; set in `setup` or `cc-cost config` → Claude accounts |
| `unassigned` | | The account this machine's usage from before accounts were told apart belongs to |
| `reportPort` | `47210` | Port of `cc-cost report --keep`, 1 to 65535 |
| `analytics` | `true` | `false` sends no [anonymous statistics](#anonymous-statistics); a run that sees `DO_NOT_TRACK` sets it |
| `reportToken` | | The secret path of `cc-cost report --keep`'s address, made on its first run; shown once when `report --keep` starts (in its address), never by `config`, `status` or `doctor`; `config set reportToken ""` removes it, and the next run makes a new one |

Command-line flags win over the file for a single run: `--sync-dir`, `--lang`, `--tz`. The file is
readable by its owner only, since it holds `reportToken`.

A new place for the data (`config set syncDir`, `config set remote`, or the question in `setup` and
`cc-cost config`) takes this machine's data with it: its header, months and prices file are copied from
the place in use to the new one and read back there before the setting is saved. When the new place
already holds this machine, the two are merged by the archive's rule (inside the cleanup window, the more
recently written one's days win; older days fill gaps), with both histories of logins and both sides'
account notes (the more recent one's where they differ); a machine there with another id is refused. The old
place keeps its copy, and the output says how to remove it (`cc-cost forget <machine> --sync-dir <old
folder>`; on a server, by hand). When the old place cannot be read (a server that is down), the setting is
refused and stays as it was; `--no-move` changes it without copying anything, and history older than
Claude Code's cleanup window then stays only in the old place. The places compared are the ones saved in
the config, so `setup --sync-dir <folder>` moves the data too; `CC_COST_DIR` names the place of every run,
before and after alike, so nothing moves while it is set. `cc-cost doctor` does not look at the old place.

cc-cost also writes three keys of its own, which `config set` does not take: `machineId` (this machine's id
in the data folder, kept across renames), `setup` (setup has run, or a cc-cost 2 installation was taken
over) and `renaming` (present only while a rename runs).

## The shared folder

Any folder a sync service keeps identical on your machines works: Dropbox, iCloud Drive, OneDrive,
Google Drive, Syncthing, a network share. cc-cost only reads and writes files there; it never talks to
the service. `setup` looks for Syncthing folders ![beta](https://img.shields.io/badge/beta-yellow), Dropbox (including business folders), OneDrive,
iCloud Drive and Google Drive, and proposes a `cc-cost` folder inside the first one found, or an existing
`cc-cost` or `claude-cost` folder there. Syncthing comes first because it is never installed by default;
to use another folder, pick **Another folder…** and type its path.

![beta](https://img.shields.io/badge/beta-yellow) marks what rests on something not checked against the real thing yet: where Syncthing keeps its
list of folders, where a second Claude Code folder keeps its login, and the Team prices. cc-cost shows
the same yellow mark wherever these appear.

Each machine writes only its own files, `machines/<machine>.cc-cost` and the files in
`machines/<machine>/`, so the sync service never sees two writers on one file. A few files are shared,
and none of them is rewritten daily: `machines/index.cc-cost`, when a machine is added or removed;
`dashboard.html` and `dashboard/`, which a machine writes only when its cc-cost is newer than the one the
page came from; and `pricing.cc-cost`, which only you write (cc-cost writes it once, to carry over
cc-cost 2's overrides).

When two machines change a shared file at once, the sync service keeps a second copy beside it (Dropbox's
"conflicted copy", Syncthing's `.sync-conflict-…`). cc-cost knows a copy by what it says it is: every
`.cc-cost` file names the path it belongs at inside it, and one kept under another path is a copy of that
path, whatever its file name (a copy made by hand too). cc-cost 2's `.json` files name nothing inside, so
for them only the exact names the services give count: Dropbox's ` (<who>'s conflicted copy <YYYY-MM-DD>)`,
Syncthing's `.sync-conflict-<YYYYMMDD>-<HHMMSS>-<id>`, and Google Drive's and OneDrive's ` (<n>)`, each just
before the extension, and only beside the file they name: alone, `machines/pc (1).json` is a cc-cost 2 file
like any other, read and counted. Reports and the page leave copies out; `cc-cost doctor` names each one
with the file it is a copy of: compare the two, then delete the copy. A machine name never makes a file a
copy, so a machine called `build-conflict-1` or `pc (1)` needs nothing done.

### Machine names

On its first sync a machine takes its name and writes it into `config.json` with a random `machineId`;
from then on a hostname change does not matter. On a data folder that already holds this machine's data,
it takes the name its sessions are stored under, so a machine whose hostname happened to differ that day
is not counted twice. The names `index` and `backup` are refused, in any letter case.

`cc-cost config set machine <name>` renames a machine: its files in the data folder are written under the
new name, read back, and only then removed under the old one. A name another machine uses is refused,
since that machine's header carries another id; a sync that meets such a header stops and asks for
another name.

A machine that will not sync again (a retired computer, or one that once synced under a wrong hostname)
keeps counting until you remove it: `cc-cost forget <name>` removes its files, in every form (see
[cli.md](cli.md#commands)). `cc-cost doctor` points out two machines that hold the same sessions.

### Your own server over SSH: Raspberry Pi, home server, VPS

To keep the data on a machine you own, set `remote` to a server you can reach with `ssh`. Nothing extra
is installed anywhere: cc-cost runs the `ssh` that comes with macOS, Linux and Windows 10 and later, and
the server needs only an SSH server, a POSIX shell and `tar` (Raspberry Pi OS, any Linux, a NAS with
BusyBox). cc-cost does not run on the server.

The server keeps the data and nothing stays on the machines but `config.json`. Each read and each write is
one `ssh` call that carries the files as a tar stream, in memory; no copy of the data folder is written on
the machine. On the server, files are written into a staging folder and moved into place. A report needs
the server as much as a sync does: when it can't be reached, the command stops with ssh's message and a
hint; `status` and `config` go on without it, and `doctor` lists it as a finding.

`cc-cost report` serves the page and the data from memory on 127.0.0.1 while the page is open, and
`cc-cost report --keep` until you stop it, at an address you can bookmark (see [cli.md](cli.md#commands)).
To open the dashboard from a phone or another computer, serve the folder with any web server on the server
(nginx, …): the page reads the files next to it.

1. **Key login.** The daily schedule and the Claude Code hook cannot type a password, so log in with a
   key that has no passphrase, or one held by an agent that is running when the schedule fires.

   ```bash
   ssh-keygen -t ed25519                  # skip if you already have ~/.ssh/id_ed25519
   ssh-copy-id pi@raspberrypi.local
   ```

   Windows has no `ssh-copy-id`; in PowerShell:
   `type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh pi@raspberrypi.local "mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys"`

2. **Point cc-cost at it** on every machine, with the same path:

   ```bash
   cc-cost config set remote pi@raspberrypi.local:cc-cost
   ```

   The address takes one of two forms:

   | Form | Example | Port |
   |---|---|---|
   | scp's `user@host:path` | `pi@raspberrypi.local:cc-cost` | 22 |
   | a URL, `ssh://` or `scp://` | `ssh://pi@raspberrypi.local:2222/cc-cost` | the one given, else 22 |

   The path is relative to the home folder on the server (`~/` is allowed); in a URL, a second `/`
   after the port starts an absolute one: `ssh://pi@host:2222//srv/cc-cost`. The folder is created on
   first use. In the scp form only the first `:` separates the server from the path, so
   `pi@host:2222:cc-cost` is refused rather than read as a folder named `2222:cc-cost`.

   A `Host` alias from `~/.ssh/config` also works as the host, with its port, user and key:

   ```
   Host pi
     HostName raspberrypi.local
     Port 2222
     User pi
   ```

   With that, the address is `pi:cc-cost`, and `ssh pi` works by hand too.

   `setup` offers it as "SSH server…" and tries the connection at once.
   The first connection records the server's host key, the way `ssh` does with
   `StrictHostKeyChecking=accept-new`; if that key changes later, cc-cost refuses to connect.
3. Run `cc-cost`. Its summary ends with `dashboard: pi@raspberrypi.local:cc-cost/dashboard.html`;
   `cc-cost status` shows the server. To stop, `cc-cost config set remote ""`.

`--offline` skips the pricing page and the version check, not the server. `--sync-dir <path>` (or
`CC_COST_DIR`) uses that folder for a run instead of the server.

A network share mounted from the server (SMB or NFS) also works as `syncDir`, without `remote`, but only
while it is mounted: away from home, or with the server off, `sync` fails.

## Price overrides

Prices come from Anthropic's pricing page (see [how-it-works.md](how-it-works.md#prices)). To use your
own, for a negotiated rate or a model the page doesn't list yet, put them in `pricing.cc-cost` in the data
folder (on the server, with `remote`), in $ per million tokens. cc-cost never rewrites that file. Its first
line names the file; the rest is JSON:

```
ccCost("pricing",
{"overrides":{
"claude-opus-5":[5,6.25,10,0.5,25],
"claude-opus-5-fast":[10,12.5,20,1,50]
}}
);
```

The order is input, cache write 5 minutes, cache write 1 hour, cache read, output. A `-fast` key prices
fast-mode calls. A file that does not read is ignored, and the output says so. A model with no price
anywhere is left out of every total and listed at the end of the output as "No price for".

The terminal applies a `pricing.cc-cost` added by hand at once; the dashboard after the next sync of any
machine. Each sync notes in its machine's header whether the file is there, and the page asks for it only
when a header says so (or a header predates that note), so a folder without one shows no "file not found"
in the browser's console.

The `overrides` of cc-cost 2's `pricing.json`, or else the `pricing` key of a cc-cost 1.x config, are copied
into `pricing.cc-cost` when a machine converts and the file does not exist yet. As long as `pricing.json`
is there, each sync also copies its overrides into a missing `pricing.cc-cost` (the terminal applies them
then), and while it holds the newest price table, that table into the machine's `prices.cc-cost`, so the
dashboard prices as the terminal does.

## Environment

| Variable | Effect |
|---|---|
| `CLAUDE_CONFIG_DIR` | Where Claude Code keeps its data; a comma-separated list is read in full. Ignored when `claudeDirs` is set |
| `CC_COST_DIR` | Shared folder for this run, like `--sync-dir` |
| `NO_COLOR` | No colors |
| `DO_NOT_TRACK` | Any value but empty, `0` or `false`: no [anonymous statistics](#anonymous-statistics), and `analytics: false` saved in the config |
| `CI` | Any value but empty: no anonymous statistics, nothing saved |
| `XDG_CONFIG_HOME` | Base of the config folder outside Windows |

Without `claudeDirs` or `CLAUDE_CONFIG_DIR`, cc-cost reads `~/.claude` and `~/.config/claude`.

### Several Claude accounts

Each account keeps its own folder (for example `CLAUDE_CONFIG_DIR=~/.claude-work claude`). `setup`
finds the `~/.claude*` folders and offers to read them all, and adds the SessionEnd hook to each one's
`settings.json`. Or set them yourself: `cc-cost config set claudeDirs "~/.claude,~/.claude-work"`, then
run `setup` again for the hooks. The list wins over `CLAUDE_CONFIG_DIR` on purpose: a hook started from
one account's session inherits that account's variable and would otherwise sync only that account.

### Accounts and plans

cc-cost tells accounts apart by the login: the one Claude Code records in each session's transcript, else
the one it keeps in `.claude.json` (`~/.claude.json` for `~/.claude`, inside the folder for any other
![beta](https://img.shields.io/badge/beta-yellow)), so the same account counts as one on every machine: a
Team seat on a Mac and the same seat in `~/.claude-work` on a PC add up. Logging a folder in to another
account no longer moves its earlier sessions along (see [how-it-works.md](how-it-works.md#accounts)). A
folder without a login, such as one used with an API key, is an account of its own on its own machine.

`setup` asks each account for a name and a plan. The plan found in the login is preselected: Pro and Max
are named there outright; for Team the login does not say which seat or what it costs, so pick Team
Premium ($125 a month), Team Standard ($25) ![beta](https://img.shields.io/badge/beta-yellow), **Sponsored / free** (a seat someone else pays for: its cost
shows, but it stays out of the plan multiple), or **Another price…** for annual billing or a negotiated
price. Change them later in `cc-cost config` → Claude accounts.

Reports can show the accounts together or one at a time:

- `cc-cost accounts` lists the cost per account, `cc-cost accounts --by-machine` per machine and account,
  and every report takes `--account <name>`. `cc-cost machines` shows each account's part under a machine
  that more than one account used, and the dashboard's Machines screen each machine's accounts with their
  cost there.
- `cc-cost plan` sets each account against its own plan, then all of them against the paid plans
  together: what you pay in total.
- `cc-cost blocks` and the rate-limit hits are per account, since every subscription has its own limits.
- The dashboard lists the accounts in its sidebar, each with its multiple against its own plan, and an
  "all accounts" choice; picking one changes every screen. The plan multiple sets the accounts in view
  against their paid plans, over the days they were in use; sponsored seats and accounts without a known
  plan are named under it instead.

Usage synced before an account was known (cc-cost 0.1 and earlier) has none. `setup` asks whose it is
on each machine; until then it shows as `(unknown)` and is priced against the `plan` setting.

## Privacy

A snapshot contains, per day, project, session, model and attribution: token counts, call counts, the
largest context and a context-size histogram. It also holds session ids with their first and last
timestamps and the rate-limit events Claude Code recorded, and for each call group the git branch (hashed
with `anonymizeProjects`, like the project), the plugin a call is attributed to, the kind of provider and
credential of the session, and the inference region when it is neither global nor unknown. It never
contains prompts, answers, code, file names or paths; a project is the name of its repository folder, or a
hash of it with `anonymizeProjects`. An account is a hash of the ids in its login, with the name and plan
you gave it; the e-mail address and name in the login are never read into a snapshot.

cc-cost makes three kinds of network request, none of which sends anything about your usage: the public
pricing page, fetched successfully at most once a day (after a failure, the next run tries again, waiting
at most 5 seconds), except by `cc-cost pricing --refresh`, which fetches when asked; the npm registry,
asked at most once a day whether a newer cc-cost is out, except by `cc-cost update`, which asks when run;
and the [anonymous statistics](#anonymous-statistics), at most one request a day. `--offline` turns all
three off for the run; `--json`, `--csv` and `--quiet` skip the version check. The dashboard loads nothing
from the network and sends nothing: its fonts are inside its stylesheet. With `remote` set, every command
reads and writes the files described above on your server over SSH.

### Anonymous statistics

To learn how many people use cc-cost and in which setups, the command line sends anonymous statistics once
a day. The first cc-cost run in a terminal says so in one line, and `cc-cost setup` always does, unless
`--quiet`; nothing is sent before that line has been shown, so a computer that only ever runs cc-cost from
the schedule or the hook sends nothing.

What is sent:

- Once a day per computer (`cc_cost_daily`): where the data is kept (`folder`, `ssh`, or `local` for this
  computer only) and, for a folder, the sync service its path suggests (`dropbox`, `icloud`, `onedrive`,
  `gdrive` or `other`; the path itself is never sent); how many machines the data folder's index lists; how
  many Claude accounts and Claude Code folders this computer reads; the plans in use (`pro`, `max5x`,
  `max20x`, `teamStandard`, `teamPremium`, `free`); whether the daily schedule and the SessionEnd hook are
  installed; the interface language; and how many times each command ran since the last such event
  (command names only: no arguments, flags or values; `doctor`, which changes nothing, is not counted).
- Once per completed `setup` (`cc_cost_setup`): the kind of place and its sync service, and whether the
  schedule and the hook are installed.
- With each request: the versions of cc-cost, Node and the operating system, the operating system and
  processor architecture, the system locale, the install id and the machine id below, and the time each
  event was recorded.

Never sent: costs, token or call counts, project, session, machine or account names, e-mail addresses,
paths, prompts or any other conversation content.

When: the first run of a local day (in the `timezone` setting) records the daily event. Events go out at
the end of a command, after its output, in one request that waits at most 3 seconds, at most once a day per
computer. The SessionEnd hook's sync (`sync --quiet --from-hook`) only records; runs in a terminal and the
scheduled sync send. After a failure (offline, no answer in time, a server error) the events wait for the
next day; at most 30 are kept, the oldest dropped first. A batch the server refuses as malformed is dropped.
Sending prints nothing and never changes the exit code. A SessionEnd hook written by cc-cost 2 has no
`--from-hook`, so its syncs count as scheduled runs until `cc-cost setup`, or the next cc-cost run in a
terminal from an installed package, updates it.

Where: to a Cloudflare Worker of cc-cost's author (`beacon-api.ugurcan-dede.workers.dev`), which adds the
country, region and city Cloudflare sees for the request and passes the events on to PostHog in the EU.
The IP address is not passed on.

The ids live in `analytics.json` in the config folder, never in the data folder. The install id is a random
UUID made on the first run. The machine id is the first 32 hex characters of a SHA-256 hash of the
computer's hardware id (IOPlatformUUID on macOS, MachineGuid on Windows, `/etc/machine-id` on Linux); on macOS
and Windows it is the same id the author's other apps send, so one computer counts once. The hardware id
itself is never sent. Deleting `analytics.json` makes a new install id; the machine id stays as long as the
hardware id does.

Turning it off: `cc-cost config set analytics false`, or `DO_NOT_TRACK` set to anything but empty, `0` or
`false`. A run that sees `DO_NOT_TRACK` saves `analytics: false` in the config and says so once, so the
scheduled runs, which do not see your shell's variables, stop too; unsetting `DO_NOT_TRACK` later does not
turn them back on, `cc-cost config set analytics true` does. Nothing is recorded or sent while `CI`
is set. Once off, `analytics.json` is deleted: the waiting events, the counts and both ids. `cc-cost status`
shows whether the statistics are on, and if not, why.
