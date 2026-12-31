# Maintenance

## Automatic runs

`cc-cost setup` offers two ways to keep the numbers current. Both run `cc-cost sync --quiet`, and a sync
that runs twice changes nothing, so having both is fine. The hook adds `--from-hook`, so its sync never
sends the [anonymous statistics](configuration.md#anonymous-statistics).

**Daily schedule, 10:23 local time**

| OS | Mechanism | Where |
|---|---|---|
| Windows | Task Scheduler task `cc-cost`, through a hidden PowerShell so no window flashes | `taskschd.msc` |
| macOS | launchd agent `com.cc-cost.sync` | `~/Library/LaunchAgents/com.cc-cost.sync.plist` |
| Linux | systemd user timer | `~/.config/systemd/user/cc-cost.timer` |

A run missed while the machine was off happens at the next start on Windows (`StartWhenAvailable`) and
Linux (`Persistent=true`). launchd catches up after sleep but not after a shutdown.

**SessionEnd hook**

Added to `~/.claude/settings.json`, so each Claude Code session is synced when it ends. The hook runs
synchronously with a 60-second timeout; a sync takes about a second, a few with a server over SSH. Other hooks in the file are kept,
and the file is copied once to `settings.json.cc-cost.bak` before the first change. If cc-cost moves,
running `setup` again updates the hook instead of adding a second one.

The hook's command is `'…/node' '…/cli.js' sync --quiet --from-hook`, each path in single quotes so that
nothing in it (`$`, a backtick, `"`) is interpreted by the shell.

On Windows, Claude Code runs a hook's command in Git Bash, or in PowerShell when it finds no Git Bash, and
that command does not parse in PowerShell. So `setup` looks for Git Bash when it runs
(`CLAUDE_CODE_GIT_BASH_PATH`, `bash.exe` beside a `git.exe` on the `PATH`, or
`%ProgramFiles%\Git\bin\bash.exe`), and where it finds none it writes PowerShell's form,
`& 'C:/…/node.exe' 'C:/…/cli.js' sync --quiet --from-hook`, with `"shell": "powershell"` on the hook.
Running `setup` again after Git Bash is installed or removed switches the form, still one hook; so does
the next cc-cost you run in a terminal when it is an npm, Yarn or pnpm install (not with `--quiet`). Until
then a hook written for Git Bash fails at every session end once Git Bash is removed, and `doctor` does
not notice that: run `cc-cost setup`.

**Removing them**

```bash
cc-cost setup --remove
```

removes the schedule and the hook, and nothing else.

**Install globally first.** The schedule and the hook store the absolute paths of Node and of cc-cost.
Under `npx` those point into a cache that gets cleaned, so `setup` refuses to install them there. When a
path they point at is gone (a Node version manager such as nvm, fnm or volta switched versions, or
cc-cost was reinstalled elsewhere), the next cc-cost you run in a terminal points the broken one at
itself and says so (the schedule's and the hook's own runs never do); one that still works is left alone. `cc-cost doctor` names a schedule or hook that
points at a missing path or at cc-cost 2.

## Updating

```bash
cc-cost update
```

updates with the package manager cc-cost was installed with (`npm i -g`, `yarn global add` or
`pnpm add -g`, each with `@latest`). The schedule and hook point at the installed package's folder, so
they pick up the new version without running `setup` again.

Reports also check the registry at most once a day and print one line when a newer version is out.
The check is skipped with `--json`, `--csv`, `--quiet` and `--offline`, so scheduled runs and scripts
never see it.

Version 0.1.0 predates `cc-cost update`; update it once with `npm i -g @ugurcandede/cc-cost@latest`.

## Checking on it

```bash
cc-cost status
```

```
version              3.0.0
config file          ~/.config/cc-cost/config.json
shared folder        ~/Dropbox/cc-cost
ssh server           none yet
this machine         work-pc
machine id           2f0c7d1e-…
machines             macbook: updated yesterday 18:12 · days with data: 30
                     work-pc: updated today 10:23 · days with data: 42
Claude Code folders  ~/.claude
Claude accounts      Work: Max 5x
transcripts kept     30 days (cleanupPeriodDays)
daily schedule       ✓ installed
SessionEnd hook      ✓ installed
prices               platform.claude.com, 18 Sep
usage statistics     on
```

The schedule and the hook show `✓ installed` only when they run this installation; otherwise the row says
what they run instead, as `✗ runs cc-cost 2.0.0 (~/…/cc-cost)` or `✗ runs another copy (~/…)`. A Task Scheduler
that does not answer within 5 seconds shows `? unknown: the scheduler did not answer in time` (`null` in `--json`).

A machine whose last update is older than its cleanup period may already have lost days that were never
synced. Machines still in the cc-cost 2 form, and files that cannot be read, get a line of their own.

```bash
cc-cost doctor
```

checks what `status` cannot see and says what to do about each finding (the layout is in
[cli.md](cli.md#commands)): a schedule or hook
that starts a missing Node or script, or cc-cost 2; two machines that hold the same sessions, so one
machine counts twice (keep the one still syncing, `forget` the other); machines in the cc-cost 2 form, and
converted machines whose cc-cost 2 copy still writes its old files;
damaged files, which leave their machine out; copies a sync service (or a hand) made; models without a
price; the size of `backup/`; and 2.0's `machines/index.json` and `pricing.json` left once no machine is
in the cc-cost 2 form. It changes nothing and exits 0 whatever it finds; `--json` lists the
findings for a script.

## New models

A model the pricing page lists is priced the day after it appears (sooner with `cc-cost pricing
--refresh`). Until then it is left out of the totals and named in "No price for" at the end of the
output; add it under `overrides` in `pricing.cc-cost` to count it right away. Chart colors are fixed per
model in `src/core/view.ts` (`ORDER`); the first model not listed there takes one spare color, and any
further ones are gray, until a release adds them at the end of the list so existing colors don't shift.

## Upgrading to cc-cost 3

Release notes for 3.0.0, and what to do.

1. Update every machine: `cc-cost update`, or `npm i -g @ugurcandede/cc-cost@latest`. The schedule and
   the hook keep working, since the installed path does not change.
2. Run `cc-cost` once on each. That machine's data is converted then (below); the others' is left alone.
3. Run `cc-cost doctor` on any of them. It names machines not converted yet, a schedule or hook still
   starting cc-cost 2, and a machine counted under two names.

A machine still on cc-cost 2 no longer sees the converted machines, and a converted machine shows a
cc-cost 2 machine in the terminal but not in the dashboard, which names it in a notice. Update them all
the same day.

What changes in the data folder:

- Every file is a `.cc-cost` file ([the file format](how-it-works.md#the-file-format)), so the dashboard
  reads it from the folder itself, from `file://` or from any web server. Each machine converts its own
  `machines/<machine>.json` and month files (or a 1.x single file, or the original script's file) on its
  first sync, reads the new files back, keeps a copy of the old ones in `backup/<date>/`, and only then
  removes them. Delete `backup/` once every machine runs cc-cost 3.
- Prices: each machine keeps the table it read in `machines/<machine>/prices.cc-cost`. Your own prices move
  from `pricing.json` to `pricing.cc-cost` at the first conversion. As long as `pricing.json` is there, a
  sync copies its overrides into a missing `pricing.cc-cost`, and while it holds the newest table (offline,
  or fetched by cc-cost 2 that day), that table, with its own date, into the machine's `prices.cc-cost`:
  the dashboard prices as the terminal from the first cc-cost 3 run, and the next online sync after a day
  fetches the page as usual. `pricing.json` is left where it is for machines still on cc-cost 2; delete it
  afterwards (until then, a deleted `pricing.cc-cost` comes back from it).
- `machines/index.cc-cost` lists the machines, and the machines not converted yet. cc-cost 2's
  `machines/index.json` stays for machines still on cc-cost 2.
- Once every machine runs cc-cost 3, delete `pricing.json` and `machines/index.json`; `doctor` names them
  then.
- `dashboard.html` loads its script and style from `dashboard/`, and holds no data.

What else changes:

- **The machine name is fixed** in `config.json` on the first sync, with an id, so a hostname change no
  longer adds a machine. `cc-cost config set machine <name>` renames one and moves its files.
  The names `index` and `backup` are refused.
- **`cc-cost report`** opens `dashboard.html` from the data folder, with no server. With an SSH server, or
  `--serve`, it serves the page from memory while the page is open. `--location` is gone; `--no-open` prints
  the path or the address.
- **SSH without a copy**: each command reads and writes the files on the server over `ssh`, in memory;
  `scp` is no longer used, and the server needs `tar`.
- **Accounts from transcripts**: a call's account comes from the login Claude Code records in the
  session, so logging a folder in to another account no longer moves its earlier sessions along.
- **A history of logins**: each sync records the Claude folder's login when it changed; every call since the
  sync before that has no login of its own counts for the new login.
- **The data moves with its place**: `config set syncDir|remote`, and the same question in `setup` and
  `cc-cost config`, copy this machine's data to the new place (`--no-move`: not). `report --keep` serves the
  dashboard until stopped, at an address that stays for a bookmark.
- **Long-prompt prices**: calls over a model's prompt threshold (today Claude Haiku 5.5 over 100,000
  tokens) are recorded apart and priced at the higher rates, from the first cc-cost 3 scan on.
- **New commands**: `doctor`, and `forget <machine>` for a machine that will not sync again.
- **Limit types in words**: `insights` names the rate-limit hits' types as the dashboard does ("5-hour
  limit", "weekly limit"); `--json` keeps the raw types.
- **`--lang`** applies to the terminal only; the dashboard follows the browser's language and the choice
  made in the page.
- A machine whose schedule or hook points at a path that is gone points it at the running cc-cost when
  run in a terminal.
- **Anonymous statistics**: once a day, the setup (where the data is kept, how many machines, accounts and
  Claude Code folders, which plans, schedule and hook), the operating system and how often each command
  ran; never costs, token counts, names or paths. Said on the first run in a terminal; off with
  `cc-cost config set analytics false` or `DO_NOT_TRACK=1`. What is sent, where and when:
  [configuration.md](configuration.md#anonymous-statistics). The page sends nothing.

### From the original cc-cost.mjs

cc-cost began as a single script that wrote `<machine>.json` files into a Dropbox folder.

1. Install cc-cost and run `setup`; it proposes the existing `claude-cost` folder when it finds one.
2. Each machine converts its old file on its first sync, as above. Its days show the project and session
   as `(unknown)`, since the old format didn't record them; days still on disk are rescanned in full.
3. On Windows, `setup` replaces the old `cc-cost` scheduled task. On macOS, unload the old agent if you
   installed one: `launchctl bootout gui/$(id -u)/com.cc-cost`.
4. Once every machine runs cc-cost 3, `report.html` can be deleted.

## Releasing

Releases are published by `.github/workflows/release.yml` when a version tag is pushed:

```bash
npm version patch          # or minor / major: bumps package.json, commits and tags vX.Y.Z
git push --follow-tags
```

The workflow checks that the tag matches `package.json` and runs `npm publish`, whose `prepack` step runs
the type check, the tests and the build. It authenticates with npm trusted publishing, so no npm token
is stored anywhere and each version carries provenance. One-time setup on npmjs.com, in the package's
settings: add a trusted publisher for GitHub Actions with user `ugurcandede`, repository `cc-cost` and
workflow `release.yml`.

## Development

Needs Node 22.18 or newer, which runs the TypeScript sources directly; the published package only needs
Node 22. All sources are erasable TypeScript (no enums, namespaces or parameter properties), with `.ts`
in relative imports.

```bash
yarn install
yarn dev daily              # builds the page, then runs src/cli/bin.ts directly; Node strips the types
yarn test                   # unit and page tests, with the coverage gate
yarn typecheck              # the CLI against Node's types, the page against the browser's (tsconfig.dom.json)
yarn build                  # esbuild: dist/cli.js, dist/dashboard.html and dist/dashboard/
yarn test:build             # the build, then the built CLI and page
yarn test:browser:docker    # the built page in Chromium, Firefox and WebKit, inside the Playwright image
yarn test:ssh:docker        # the SSH store against a real sshd in Docker
yarn e2e:docker             # the packed CLI on several machines, a real sshd and a shared folder, in Docker
```

**Dependencies.** The published package installs nothing: `yarn build` bundles everything into `dist/`,
Preact (the page's components) included. The rest are for development only: esbuild (the build),
TypeScript and `@types/node`, happy-dom (a DOM for the page's tests), the two `@fontsource` fonts (inlined
into the page's stylesheet as data: URLs, so the page loads nothing from the network) and Playwright (the
browser tests). The page's script and style get a content hash in their names, so a page and the assets
of another version never mix while a sync service is still copying them.

**Tests.** `yarn test` runs every unit test, the page's components under happy-dom included, and fails below
100% of lines, branches and functions in `src/`. Two files are left out, each with its reason at its top:
`src/cli/bin.ts`, which reads the real process (tests spawn it instead), and `src/dashboard/entry.ts`, which
starts the page on the real window (tests start it on their own). The browser tests prove what a unit test
cannot: the built page opened from `file://` and over HTTP shows the totals the CLI prints, and every screen,
from 600 to 1920 px wide, light and dark, in English and Turkish, neither scrolls sideways nor lets text
spill, boxes overlap or stick out of their parent (`test/browser/layout.test.ts`). Locally they run
in Docker, with the engines pinned in the Playwright image, through `yarn test:browser:docker`, which builds
first; CI installs the engines on its runners and runs them there (`yarn test:browser`). `test/v2/` holds
cc-cost 2's writer, frozen, so the conversion is tested on files cc-cost 2 really wrote, and
`test/fixtures/v2-reports.json` what cc-cost 2 printed for one of them.

**The isolation guard.** Every test script preloads `test/isolate.mjs`. The run gets a home, config folder,
Claude folder and data folder of its own in a fresh temp folder, removed at exit; a child process gets those
too, unless its own environment sets a key to a value, `DO_NOT_TRACK=1` among them, so no cc-cost a test starts sends
statistics; fetch, http and https reach only this computer; and a
failed equality of anything but plain data fails in one short line instead of walking a whole DOM. Its
limits: a child process does not get the preload, so a spawned cc-cost runs with `--offline`;
worker_threads, net, tls, http2, dgram, WebSocket, dns and `new http.ClientRequest` are not patched; and
only the equality functions of `node:assert/strict` (and the `Strict` ones of `node:assert`) are bounded,
not the loose `assert.equal` and `assert.deepEqual`, nor `ok`, `match` or `throws`, so a test checks an
element's presence as a boolean. A test that needs more isolates it itself. Run a single file the same way:

```bash
node --max-old-space-size=4096 --import ./test/isolate.mjs --test test/core/pricing.test.ts
```

**Rules that span files.**

- The archive format (`src/core/types.ts`) outlives the transcripts it was built from: add fields at the
  end, never change the meaning of an existing one. Every earlier form stays readable.
- `src/core/` is shared with the page through the bundle, so the browser prices with the same code as the
  terminal: it imports only from `src/core/` and uses no `node:` API. `src/dashboard/` may import
  `src/core/`, `src/i18n/` and Preact.
- Each machine writes only its own files; shared files are written only when they must change.
- Every user-facing string is in `src/i18n/en.ts` and `src/i18n/tr.ts`; `test/i18n/i18n.test.ts` checks
  that Turkish mirrors English. Adding a command or flag touches `src/cli/main.ts` and `src/cli/context.ts`,
  the `help` text in both languages, and `docs/cli.md`.

Where things are, in the order data flows through them:

| Folder | Does |
|---|---|
| `src/scan/` | Claude Code folders, transcripts → rows per day, project, session, model, account; accounts |
| `src/core/` | Types, the `.cc-cost` container, months, plans, prices, costing and totals, what each screen shows (`view.ts`) |
| `src/store/` | The data folder: a local folder, or a server over SSH (tar over one `ssh` call) |
| `src/archive/` | A machine's snapshot: loading every form, the merge, sync, conversion, rename, `forget`, prices |
| `src/cli/` | `main.ts` (the command and its exit code), `context.ts` (settings, the store), `commands/`, the page and its local server |
| `src/reports/` | Terminal reports |
| `src/setup/` | Synced folders, the schedule, the Claude Code hook, the wizard and its prompts |
| `src/dashboard/` | The page: Preact components written with `h`, charts in SVG, `style.css` |
| `src/i18n/` | Every user-facing string, in English and Turkish |
| `scripts/build.mjs` | The esbuild build |

**End to end in Docker.** `yarn e2e:docker` (`scripts/e2e/`) builds and packs cc-cost in a `node:24` container,
installs the package with `npm i -g` on four machine containers, and runs it there, never on this computer:
`ssh-a` and `ssh-b` keep their data on a real sshd (`scripts/sshd/`), `dir-a` and `dir-b` on a shared folder that a
Dropbox-like service copies between their two volumes with a few seconds' delay, conflicted copies included. 2.0's
writer (`test/v2/`) leaves data on both first. The runner makes the transcripts itself and counts and prices them on
its own, then checks the conversion, two machines on one store, locks and syncs at once, a connection cut during a
write, rename and `forget`, the page in Chromium (Playwright image) from `file://`, from memory and with `--keep`,
prices, the hook, a machine moving between the server and a folder, a login that changes, the anonymous statistics
(a fake beacon-api Worker on each machine's loopback; every other run has `DO_NOT_TRACK=1`), and `setup --remove`. It
prints one line per check and exits 1 if any fails. Everything it makes is named `cc-cost-e2e-*` and removed at the
end, and a run still in progress stops another; the repo is mounted read-only and no port is published. Only the
build container is on Docker's default bridge, to reach the npm registry for `yarn install`; the machines and the
server share an internal network, the sync service has none, and the browser either none or the machine's own.
The images are pinned by digest. It needs Docker and Node 22.18 or newer on this computer, for the runner. A run
takes a minute or two.

A demo mode runs the sources against two pretend machines, one with two Claude accounts, and a
throwaway SSH server in Docker, without touching your real setup. See
[scripts/demo/README.md](../scripts/demo/README.md).

## Screenshots

The images in `docs/assets` and [screenshots.md](screenshots.md) come from the demo: `demo.sh build` (the page
built as the next major release, so it names that version),
`demo.sh up`, the two accounts named Personal (Max 5x) and Work (Team Premium), both machines synced, then
`demo-pc report --no-open`, which prints where the page is. Each dashboard image is one screen in
Playwright's Chromium, in a window 1280 pixels wide and as tall as the screen (`accounts` and `turkish`:
900), in the dark theme unless the image says otherwise. The terminal images are the demo's colored
output rendered as HTML by `scripts/demo/termshot.cjs` and captured the same way, each cropped to its
window. Both were reduced with `pngquant --quality=85-100` and `optipng -o2`. The retakes ran the demo
machines and the browser in the `mcr.microsoft.com/playwright` image, beside the demo's SSH server, so
nothing ran on the computer itself; the last one, of `machines` only, ran both demo machines in that image
on one shared folder instead of the server (the same transcripts, logins, names and plans), with
`report --serve --no-open` and pngquant and optipng installed in the container. The sample data is deterministic (`scripts/demo/transcripts.cjs`), so
a retake after a change shows the same numbers, shifted to the last 75 days.
