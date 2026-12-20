# A tour of cc-cost

## One page, every machine

`cc-cost report` opens the dashboard: one page beside the data, which reads it when opened, straight
from a synced folder or handed over by cc-cost when the data is on your own server. The overview shows
the last 30 days across both machines and both accounts: what is running right now, the API equivalent
and where it goes, what the plans cost against it, the pace, the daily cost stacked by model, what stands
out, and the top models and projects.

![The overview: the receipt, the pace, the daily cost chart and what stands out](assets/dashboard-dark.png)

The sidebar leads to a screen per question; the header above every screen sets the period (today, 7
days, 30 days, this month, all; under More, yesterday, the last 90 days or a range of days of your own)
and filters by machine, project and model. The daily chart splits by model, account, project or machine.
The page remembers these choices in the browser; "Reset view", under the filters, forgets them.

## Several Claude accounts, each against its own plan

A Max account and a Team seat on one machine, or the same seat on two machines: cc-cost tells them apart
by the login in each Claude Code folder. The sidebar lists every account with its plan, its multiple
(what its usage would cost at API prices over what its plan costs) and its cost and share of the period.
Picking one narrows every screen to
it; "All accounts" sets them against what the paid plans cost together. A sponsored seat shows its cost
but stays out of the multiple.

![The Work account picked in the sidebar: the overview for that account alone](assets/accounts.png)

## By model

Cost, share, calls, average context, cache reads and output per model; how each model's cost splits
into input, cache writes, cache reads and output; what the same tokens would cost on another model; and
the prices in use. Fast-mode calls show as `<model>-fast`.

![Cost by model, where each model's money goes, the same tokens on another model, prices](assets/models.png)

## By project

A project is the git repository the session ran in. Pick one for its daily cost, its models and its
costliest sessions.

![Every project, with the selected one's daily cost, models and sessions](assets/projects.png)

## The sessions that cost the most

The costliest sessions in the range, or those with the largest contexts, or the newest, with their
project, machine, account, start, last activity, duration, calls and average context. The session id is the one Claude
Code shows in `/resume`. Below, how many calls fell in each context size: every call re-reads the whole
conversation, so a session that sits above 200K tokens is worth a `/compact`.

![The most expensive sessions, and calls by context size](assets/sessions.png)

## Subagents, skills, MCP servers

What the main thread costs against the subagents it spawned, and which skills and MCP servers the calls
were attributed to.

![Main thread and subagents, skills, MCP servers](assets/attribution.png)

## Machines

Each machine with its accounts, when it last synced, its calls and its share; where the data is; every account
with its plan and the machines it was used on; and a check of the setup.

![Machines, where the data is, accounts and plans, setup check](assets/machines.png)

## Limits and plans

Month by month, what the usage would cost at API prices against every plan; today's 5-hour blocks per
account; every rate-limit hit Claude Code recorded, with its account and machine; and the busiest hours.
Limits are per account, so the blocks and the hits are too.

![Month by month against every plan, today's 5-hour blocks, limit hits, busiest hours](assets/limits.png)

## Light or dark, English or Turkish

The dashboard follows the system theme, or the light or dark one chosen at the bottom of the sidebar,
with the language next to it. Both are remembered in the browser. Above them, the sidebar shows when the
machines last synced, the prices in use and the days the records cover.

![The overview in the light theme](assets/dashboard-light.png)

![The overview in Turkish](assets/turkish.png)

## In the terminal

Every number on the dashboard is also a terminal report, with the same filters (`--last`, `--account`,
`--machine`, `--project`, `--model`, ...) and `--json` or `--csv` for scripts.

`cc-cost` alone syncs this machine and prints the summary: by month, account,
machine, model, project and token type.

![cc-cost: the summary](assets/terminal-summary.png)

`cc-cost plan` puts the API equivalent against every plan's price per month, then each account against
its own plan and all of them against the paid plans together. Rate-limit hits sit beside it: they are
the direct signal of a plan that is too small.

![cc-cost plan](assets/terminal-plan.png)

`cc-cost insights` reads the numbers for you: cache hit ratio, context sizes, the largest sessions,
attribution, effort, what the same tokens would cost on another model, the busiest hours, the limits.

![cc-cost insights](assets/terminal-insights.png)

`cc-cost projects`, like `models`, `machines`, `accounts`, `sessions`, `agents`, `skills`, `mcp`, and
`daily`, `weekly`, `monthly` for the periods.

![cc-cost projects --last 30](assets/terminal-projects.png)
