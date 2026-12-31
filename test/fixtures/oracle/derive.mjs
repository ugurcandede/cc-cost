// The oracle's own derivation: reads the fixture's Claude Code folders and writes expected.json.
// Plain Node, no import from src/ or any package: every rule below is taken from docs/*.md, the UI wording in
// src/i18n/en.ts and the pricing page (rates.md), and each is named where it is used. Run: node derive.mjs
// (it rewrites expected.json next to it; the committed file is what the tests read).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---------- the setting (README.md)
const TZ = 'Europe/Berlin';
const NOW = '2026-11-12T14:20:00.000Z'; // 15:20 in Berlin, a Thursday
const SYNCS = { desk: '2026-11-12T13:10:00.000Z', laptop: '2026-11-12T14:00:00.000Z' };
const FOLDERS = { desk: ['claude'], laptop: ['claude', 'claude-club'] };
const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// login ids → the account's name and plan, as each machine's config gives them
const ACCOUNTS = [
    { name: 'Personal', uuid: U(0xa1), org: U(0xb1), plan: 'max5x' },
    { name: 'Work', uuid: U(0xa2), org: U(0xb2), plan: 'teamPremium' },
    { name: 'Club', uuid: U(0xa3), org: U(0xb3), plan: 'free' },
];
const PLAN_PRICE = { pro: 20, max5x: 100, max20x: 200, teamStandard: 25, teamPremium: 125 }; // rates.md; free: none
// the account of the second, small fixture (resets/, expected.md §10)
const SOLO = { name: 'Solo', uuid: U(0xa4), org: U(0xb4), plan: 'max5x' };
const nameOf = (uuid, org) => [...ACCOUNTS, SOLO].find((a) => a.uuid === uuid && a.org === org)?.name ?? '?';

// ---------- rates.md, $/MTok: input, write 5m, write 1h, read, output
const RATES = {
    'claude-opus-5-5': [4, 5, 8, 0.2, 20],
    'claude-opus-5-5-fast': [8, 10, 16, 0.4, 40],
    'claude-sonnet-5-5': [2, 2.5, 4, 0.1, 10],
    'claude-haiku-5-5': [0.1, 0.125, 0.2, 0.01, 0.5],
};
const TIERS = { 'claude-haiku-5-5': { over: 100000, rates: [0.5, 0.625, 1, 0.05, 2.5] } };
const WEB_SEARCH = 0.01; // $10 per 1,000
const ratesOf = (model, prompt) => (TIERS[model] && prompt > TIERS[model].over ? TIERS[model].rates : RATES[model]);

// ---------- local time (docs/how-it-works.md: "A day ends at local midnight in the configured time zone")
const parts = (iso) => {
    const f = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
    const o = Object.fromEntries(f.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
    return { date: `${o.year}-${o.month}-${o.day}`, hour: Number(o.hour), minute: Number(o.minute), weekday: o.weekday };
};
const localHM = (ms) => {
    const p = parts(new Date(ms).toISOString());
    return `${p.date} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
};
const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5) + 1; // inclusive
const weekdayOf = (date) => new Date(date + 'T00:00:00Z').getUTCDay(); // 0 Sunday
const mondayOf = (date) => addDays(date, -((weekdayOf(date) + 6) % 7));
const TODAY = parts(NOW).date;

// ---------- reading the transcripts (docs/how-it-works.md "Per run", "Duplicates", "Accounts")
function filesUnder(dir) {
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...filesUnder(p));
        else if (e.name.endsWith('.jsonl')) out.push(p);
    }
    return out;
}

// The calls (deduplicated, each with its account and cost) and the limit hits of some machines' Claude Code folders
function readMachines(base, machines) {
const calls = [];
const limits = [];
const scanned = {};
for (const [machine, folders] of Object.entries(machines)) {
    const kept = new Map(); // message id + request id → the copy kept (most output; the first on a tie)
    let files = 0, lines = 0;
    const machineLimits = [];
    for (const folder of folders) {
        const root = path.join(base, machine, folder);
        const login = JSON.parse(fs.readFileSync(path.join(root, '.claude.json'), 'utf8')).oauthAccount;
        const folderAccount = nameOf(login.accountUuid, login.organizationUuid);
        const all = filesUnder(path.join(root, 'projects')).map((f) => ({ f, lines: fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) }));
        // owners recorded per session in any file of the folder
        const ownersOf = {};
        for (const { lines: ls } of all)
            for (const l of ls) if (l.type === 'session-owner') (ownersOf[l.sessionId] ??= new Set()).add(nameOf(l.accountUuid, l.organizationUuid));
        for (const { f, lines: ls } of all) {
            files++;
            // 1. the owner record before the line in its file, else the first one in the file, else the session's owner
            //    recorded elsewhere when there is one, else (first sync, no stored account) the folder's current login
            const accountAt = (i, sid) => {
                const own = ls.map((l, j) => [l, j]).filter(([l]) => l.type === 'session-owner' && l.sessionId === sid);
                const before = own.filter(([, j]) => j < i).at(-1);
                if (before) return nameOf(before[0].accountUuid, before[0].organizationUuid);
                if (own.length) return nameOf(own[0][0].accountUuid, own[0][0].organizationUuid);
                if (ownersOf[sid]?.size === 1) return [...ownersOf[sid]][0];
                return folderAccount;
            };
            ls.forEach((l, i) => {
                if (l.quotaLimits) machineLimits.push({ machine, ts: l.timestamp, type: l.quotaLimits.rateLimitType, status: l.quotaLimits.status, resetsAt: l.quotaLimits.resetsAt, account: accountAt(i, l.sessionId) });
                if (l.type !== 'assistant' || !l.message?.usage) return;
                lines++;
                const key = l.message.id + '|' + l.requestId;
                const u = l.message.usage;
                const was = kept.get(key);
                if (was && was.u.output_tokens >= u.output_tokens) return;
                kept.set(key, { l, u, machine, account: accountAt(i, l.sessionId), file: path.relative(HERE, f) });
            });
        }
    }
    // one hit per limit period (type, reset time, account), at its first event (docs: "retries within one limit period count once")
    const seen = new Map();
    for (const e of machineLimits.sort((a, b) => (a.ts < b.ts ? -1 : 1))) {
        const k = [e.account, e.type, e.resetsAt].join('|');
        if (!seen.has(k)) seen.set(k, e);
    }
    limits.push(...seen.values());
    // a limit period seen by another machine too counts once, at its first event (expected.md §10.1)
    limits.sort((a, b) => (a.ts < b.ts ? -1 : 1));
    limits.splice(0, limits.length, ...new Map(limits.map((l) => [[l.account, l.type, l.resetsAt].join('|'), l]).reverse()).values());
    limits.sort((a, b) => (a.ts < b.ts ? -1 : 1));
    scanned[machine] = { files, callLines: lines, duplicates: lines - kept.size };
    for (const { l, u, account, file } of kept.values()) {
        const split = u.cache_creation;
        // docs/how-it-works.md: the 1h tier is Claude Code's; tests/README: a counter without the split is the 5m tier
        const w5 = split ? split.ephemeral_5m_input_tokens ?? 0 : u.cache_creation_input_tokens ?? 0;
        const w1 = split ? split.ephemeral_1h_input_tokens ?? 0 : 0;
        const t = { input: u.input_tokens ?? 0, write5m: w5, write1h: w1, read: u.cache_read_input_tokens ?? 0, output: u.output_tokens ?? 0 };
        const prompt = t.input + t.write5m + t.write1h + t.read;
        const model = l.message.model + (u.speed === 'fast' ? '-fast' : '');
        const r = ratesOf(model, prompt);
        const byType = { input: (t.input * r[0]) / 1e6, write5m: (t.write5m * r[1]) / 1e6, write1h: (t.write1h * r[2]) / 1e6, read: (t.read * r[3]) / 1e6, output: (t.output * r[4]) / 1e6 };
        const webSearch = u.server_tool_use?.web_search_requests ?? 0;
        const web = webSearch * WEB_SEARCH;
        const cost = byType.input + byType.write5m + byType.write1h + byType.read + byType.output + web;
        const p = parts(l.timestamp);
        calls.push({
            id: l.message.id.replace('msg_oracle_', ''), machine, account, session: l.sessionId, project: path.basename(l.cwd), model,
            agent: l.attributionAgent ?? (l.isSidechain ? 'subagent' : 'main'), skill: l.attributionSkill, mcp: l.attributionMcpServer, bg: l.sessionKind === 'bg',
            ts: l.timestamp, date: p.date, hour: p.hour, weekday: p.weekday, ...t, thinking: u.output_tokens_details?.thinking_tokens ?? 0,
            webSearch, webFetch: u.server_tool_use?.web_fetch_requests ?? 0, prompt, longPrompt: r !== RATES[model], byType, web, cost,
            // docs/how-it-works.md "Prices": what the cache reads would have cost at the input price
            readAtInput: (t.read * r[0]) / 1e6, file,
        });
    }
}
calls.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id < b.id ? -1 : 1));
return { calls, limits, scanned };
}
const { calls, limits, scanned } = readMachines(HERE, FOLDERS);

// ---------- aggregation helpers
const sum = (cs, f) => cs.reduce((s, c) => s + f(c), 0);
const tok = (cs) => ({
    input: sum(cs, (c) => c.input), write5m: sum(cs, (c) => c.write5m), write1h: sum(cs, (c) => c.write1h), read: sum(cs, (c) => c.read),
    output: sum(cs, (c) => c.output), thinking: sum(cs, (c) => c.thinking), webSearch: sum(cs, (c) => c.webSearch), webFetch: sum(cs, (c) => c.webFetch),
    maxContext: Math.max(0, ...cs.map((c) => c.prompt)),
});
const totals = (cs) => ({
    cost: sum(cs, (c) => c.cost), calls: cs.length, ...tok(cs),
    // the cost by token type (label `item`: uncached input, cache write, cache read, output, web search)
    costs: {
        input: sum(cs, (c) => c.byType.input), cacheWrite: sum(cs, (c) => c.byType.write5m + c.byType.write1h), cacheRead: sum(cs, (c) => c.byType.read),
        output: sum(cs, (c) => c.byType.output), webSearch: sum(cs, (c) => c.web),
    },
});
const group = (cs, key) => {
    const m = new Map();
    for (const c of cs) {
        const k = key(c);
        if (k === undefined) continue;
        m.set(k, [...(m.get(k) ?? []), c]);
    }
    return m;
};
const byCost = (rows) => rows.sort((a, b) => b.cost - a.cost);
const dimension = (cs, key, label) => {
    const all = sum(cs, (c) => c.cost);
    return byCost([...group(cs, key)].map(([k, g]) => ({
        [label]: k, ...totals(g), share: sum(g, (c) => c.cost) / all, avgContext: sum(g, (c) => c.prompt) / g.length, sessions: new Set(g.map((c) => c.session)).size,
        // the tokens of the calls priced at a long-prompt rate (the page's "{tokens} tokens at the long-context price")
        tierTokens: sum(g.filter((c) => c.longPrompt), (c) => c.input + c.write5m + c.write1h + c.read + c.output),
    })));
};
const inRange = (cs, from, to) => cs.filter((c) => c.date >= from && c.date <= to);
const FIRST_DAY = calls[0].date;

// ---------- 5-hour windows (Task 1 rules, see README.md): UTC minutes, per account across every machine and folder,
// background calls included; start at the first call's minute, 300 minutes long, the next at the first call at or after
// the end; a rejected five_hour hit with resetsAt fixes the window it falls in to [resetsAt − 5 h, resetsAt).
// expected.md §8 and §10: UTC minutes; per account across every machine and folder, background calls included. A rejected
// five_hour hit (its event inside [resetsAt − 5 h, resetsAt)) makes that window, with or without calls in it; otherwise a
// window opens at the first call at or after the last one's end and lasts 300 minutes, cut where a hit's window starts;
// each call goes by its minute to the window holding it. An hourly record (one machine, local hour, model, account) split
// between windows gives each the exact minute share of its cost, and whole calls and tokens by the largest remainder.
function windowsOf(calls, limits, now) {
    const out = [];
    const minuteOf = (c) => Math.floor(Date.parse(c.ts) / 60000);
    const nowMin = Date.parse(now) / 60000;
    for (const [account, cs] of group(calls, (c) => c.account)) {
        const own = limits.filter((l) => l.account === account);
        const fixed = [...new Map(own.filter((l) => l.type === 'five_hour' && l.status === 'rejected' && l.resetsAt)
            .map((l) => [l.resetsAt, { start: l.resetsAt / 60 - 300, end: l.resetsAt / 60, at: Math.floor(Date.parse(l.ts) / 60000) }])).values()]
            .filter((f) => f.at >= f.start && f.at < f.end).map((f) => ({ start: f.start, end: f.end, fixed: true })).sort((a, b) => a.start - b.start);
        const ws = [...fixed];
        let cur;
        for (const m of [...new Set(cs.map(minuteOf))].sort((a, b) => a - b)) {
            if (fixed.some((f) => m >= f.start && m < f.end) || (cur && m < cur.end)) continue;
            const next = fixed.find((f) => f.start > m);
            cur = { start: m, end: Math.min(m + 300, next ? next.start : Infinity) };
            ws.push(cur);
        }
        ws.sort((a, b) => a.start - b.start);
        const inW = (w, m) => m >= w.start && m < w.end;
        // each hourly record's part in each window
        const parts = new Map(ws.map((w) => [w, { cost: 0, calls: 0, tokens: 0 }]));
        for (const g of group(cs, (c) => [c.machine, c.date, c.hour, c.model].join('|')).values()) {
            const minutes = [...new Set(g.map(minuteOf))];
            const shares = ws.map((w) => minutes.filter((m) => inW(w, m)).length / minutes.length).map((x, i) => [ws[i], x]).filter(([, x]) => x > 0);
            const whole = (total) => {
                const raw = shares.map(([, x]) => x * total);
                const got = raw.map(Math.floor);
                let left = total - got.reduce((a, b) => a + b, 0);
                for (const i of raw.map((r, i) => i).sort((a, b) => (raw[b] - Math.floor(raw[b])) - (raw[a] - Math.floor(raw[a])))) if (left-- > 0) got[i]++;
                return got;
            };
            const cost = sum(g, (c) => c.cost), n = whole(g.length), tk = whole(sum(g, (c) => c.input + c.write5m + c.write1h + c.read + c.output));
            shares.forEach(([w, x], i) => {
                const p = parts.get(w);
                p.cost += x * cost; p.calls += n[i]; p.tokens += tk[i];
            });
        }
        for (const w of ws) {
            const inside = cs.filter((c) => inW(w, minuteOf(c)));
            const active = nowMin >= w.start && nowMin < w.end;
            out.push({
                account, start: localHM(w.start * 60000), end: localHM(w.end * 60000), startUtc: new Date(w.start * 60000).toISOString(), endUtc: new Date(w.end * 60000).toISOString(),
                ...parts.get(w),
                // the calls whose own minute is inside, for reference: they differ only where an hour is shared
                callsInside: inside.map((c) => c.id), costInside: sum(inside, (c) => c.cost),
                active, minutesLeft: active ? w.end - nowMin : 0, fromLimit: !!w.fixed,
                // rejected hits of the account inside the window
                hits: own.filter((l) => l.status === 'rejected' && inW(w, Date.parse(l.ts) / 60000)).length,
            });
        }
    }
    return out.sort((a, b) => (a.startUtc < b.startUtc ? -1 : 1));
}
const BLOCKS = windowsOf(calls, limits, NOW);
const hm = (min) => `${Math.floor(min / 60)}h ${min % 60}m`;

// ---------- the reports
function periodRows(cs, keyOf) {
    return [...group(cs, keyOf)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, g]) => ({ key: k, ...totals(g), cacheWrite: sum(g, (c) => c.write5m + c.write1h) }));
}
const items = (cs) => ({
    read: sum(cs, (c) => c.byType.read), write: sum(cs, (c) => c.byType.write5m + c.byType.write1h), output: sum(cs, (c) => c.byType.output),
    input: sum(cs, (c) => c.byType.input), web: sum(cs, (c) => c.web),
});
const BUCKETS = [50000, 200000, 500000];
const bucketOf = (prompt) => BUCKETS.filter((b) => prompt >= b).length;
const repriced = (cs, target) =>
    sum(cs, (c) => {
        const r = RATES[target];
        return (c.input * r[0] + c.write5m * r[1] + c.write1h * r[2] + c.read * r[3] + c.output * r[4]) / 1e6 + c.web;
    });

function insights(cs, from, to) {
    const t = totals(cs);
    const it = items(cs);
    const promptAll = sum(cs, (c) => c.prompt);
    const byWeekday = [...group(cs, (c) => c.weekday)].map(([k, g]) => [k, sum(g, (c) => c.cost)]).sort((a, b) => b[1] - a[1]);
    const byHour = [...group(cs, (c) => c.hour)].map(([k, g]) => [k, sum(g, (c) => c.cost)]).sort((a, b) => b[1] - a[1]);
    const hits = limits.filter((l) => l.status === 'rejected' && parts(l.ts).date >= from && parts(l.ts).date <= to);
    return {
        cost: t.cost, calls: t.calls, perCall: t.cost / t.calls,
        activeDays: new Set(cs.map((c) => c.date)).size, calendarDays: daysBetween(from, to),
        avgContext: promptAll / t.calls, maxContext: t.maxContext,
        hitRatio: t.read / promptAll,
        readCostShare: it.read / t.cost, writeCostShare: it.write / t.cost,
        // "1-hour tier: {tier}" beside the writes' share of cost: the 1-hour part of the cache-write tokens (cc-cost's
        // reading, confirmed in expected.md §6; by cost it would be oneHourShareOfWriteCost)
        oneHourWriteCost: sum(cs, (c) => c.byType.write1h), oneHourShareOfWriteCost: sum(cs, (c) => c.byType.write1h) / it.write,
        oneHourShareOfWriteTokens: t.write1h / (t.write5m + t.write1h),
        buckets: [0, 1, 2, 3].map((b) => {
            const g = cs.filter((c) => bucketOf(c.prompt) === b);
            return { calls: g.length, cost: sum(g, (c) => c.cost), costShare: sum(g, (c) => c.cost) / t.cost };
        }),
        items: it,
        thinkingShare: t.thinking / t.output,
        fast: totals(cs.filter((c) => c.model.endsWith('-fast'))),
        busiestWeekday: byWeekday[0][0], busiestWeekdayCost: byWeekday[0][1], busiestHour: byHour[0][0], busiestHourCost: byHour[0][1],
        limits: { hits: hits.length, types: [...new Set(hits.map((h) => h.type))], last: hits.at(-1)?.ts },
        whatIf: Object.fromEntries(Object.keys(RATES).filter((m) => !m.endsWith('-fast')).map((m) => [m, repriced(cs, m)])),
        saved: sum(cs, (c) => c.readAtInput - c.byType.read),
    };
}

// docs/configuration.md "Accounts and plans": "The plan multiple sets the accounts in view against their paid plans, over
// the days they were in use". Each account's days run from its first to its last day of use in view; the paid plans'
// pace together is the sum of each paid account's own pace. A month's days are its days between the first and the last
// day with usage in view (definition confirmed against cc-cost, expected.md §7). `hits`: the rejected limits in view.
function planReport(cs, hits, accountList = ACCOUNTS) {
    const dates = [...new Set(cs.map((c) => c.date))].sort();
    const from = dates[0], to = dates.at(-1);
    const rejected = hits.filter((l) => l.status === 'rejected');
    const months = [...group(cs, (c) => c.date.slice(0, 7))].sort(([a], [b]) => (a < b ? -1 : 1)).map(([month, g]) => {
        const mFrom = month + '-01' > from ? month + '-01' : from;
        const mEnd = addDays(addDays(month + '-01', 31).slice(0, 7) + '-01', -1);
        const mTo = mEnd < to ? mEnd : to;
        const days = daysBetween(mFrom, mTo);
        const cost = sum(g, (c) => c.cost);
        const per30 = (cost / days) * 30;
        return {
            month, cost, days, per30, multiples: Object.fromEntries(Object.entries(PLAN_PRICE).map(([p, price]) => [p, per30 / price])),
            hits: rejected.filter((l) => parts(l.ts).date.slice(0, 7) === month).length,
        };
    });
    const days = daysBetween(from, to);
    const accounts = accountList.map((a) => {
        const g = cs.filter((c) => c.account === a.name);
        if (!g.length) return undefined;
        const own = [...new Set(g.map((c) => c.date))].sort();
        const aDays = daysBetween(own[0], own.at(-1));
        const cost = sum(g, (c) => c.cost);
        const price = a.plan === 'free' ? 0 : PLAN_PRICE[a.plan]; // a sponsored seat costs nothing (rates.md)
        const per30 = (cost / aDays) * 30;
        return { account: a.name, plan: a.plan, price: price ?? null, days: aDays, cost, per30, multiple: price ? per30 / price : null, hits: rejected.filter((l) => l.account === a.name).length };
    }).filter(Boolean).sort((a, b) => b.cost - a.cost);
    const paid = accounts.filter((a) => a.price);
    const paidPrice = sum(paid, (a) => a.price), paidPer30 = sum(paid, (a) => a.per30);
    const all = sum(cs, (c) => c.cost);
    return {
        days, months, accounts,
        // the whole range: its cost over 30 days at its pace, against every plan
        total: { days, cost: all, per30: (all / days) * 30, multiples: Object.fromEntries(Object.entries(PLAN_PRICE).map(([p, price]) => [p, ((all / days) * 30) / price])), hits: rejected.length },
        combined: { n: paid.length, price: paidPrice, cost: sum(paid, (a) => a.cost), per30: paidPer30, multiple: paidPrice ? paidPer30 / paidPrice : null },
        sponsored: accounts.filter((a) => a.plan === 'free').map((a) => a.account),
    };
}

function cliReports(cs, from, to) {
    const dayRows = periodRows(cs, (c) => c.date);
    return {
        totals: totals(cs),
        daily: dayRows,
        dailyBreakdown: [...group(cs, (c) => c.date + ' ' + c.model)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, g]) => ({ date: k.slice(0, 10), model: k.slice(11), ...totals(g) })),
        weekly: periodRows(cs, (c) => mondayOf(c.date)),
        monthly: periodRows(cs, (c) => c.date.slice(0, 7)),
        models: dimension(cs, (c) => c.model, 'model'),
        machines: dimension(cs, (c) => c.machine, 'machine').map((m) => ({ ...m, accounts: dimension(cs.filter((c) => c.machine === m.machine), (c) => c.account, 'account') })),
        accounts: dimension(cs, (c) => c.account, 'account'),
        accountsByMachine: byCost([...group(cs, (c) => c.machine + '|' + c.account)].map(([k, g]) => ({ machine: k.split('|')[0], account: k.split('|')[1], ...totals(g) }))),
        projects: dimension(cs, (c) => c.project, 'project'),
        sessions: byCost([...group(cs, (c) => c.session)].map(([s, g]) => ({
            session: s, id8: s.slice(0, 8), project: g[0].project, ...totals(g), avgContext: sum(g, (c) => c.prompt) / g.length,
            first: g.map((c) => c.ts).sort()[0], last: g.map((c) => c.ts).sort().at(-1),
            minutes: Math.round((Date.parse(g.map((c) => c.ts).sort().at(-1)) - Date.parse(g.map((c) => c.ts).sort()[0])) / 60000),
        }))),
        agents: dimension(cs, (c) => c.agent, 'agent'),
        skills: dimension(cs, (c) => c.skill, 'skill'),
        mcp: dimension(cs, (c) => c.mcp, 'mcp'),
        insights: insights(cs, from, to),
        plan: planReport(cs, limits.filter((l) => parts(l.ts).date >= from && parts(l.ts).date <= to)),
    };
}

// ---------- the page (labels from src/i18n/en.ts `dash`): one period of days, today included
const PERIODS = {
    today: [TODAY, TODAY], '7d': [addDays(TODAY, -6), TODAY], '30d': [addDays(TODAY, -29), TODAY],
    month: [TODAY.slice(0, 8) + '01', TODAY], all: [FIRST_DAY, TODAY],
};
const monthEnd = addDays(addDays(TODAY.slice(0, 8) + '01', 31).slice(0, 8) + '01', -1);

// `cs`: the calls the filters keep, every date. Definitions confirmed against cc-cost (expected.md §9): the pace counts
// the days from the period's start, or from the first day the filters keep when that is later (days before a record
// starts are not idle days); per workday is the weekdays' cost over the weekdays; the active days are counted of the
// calendar days from the first to the last day with usage; the comparison is with the same span just before, only when
// the record covers all of it.
function pagePeriod(cs, [since, to], name, accountsInView) {
    const first = cs.map((c) => c.date).sort()[0];
    const from = since > first ? since : first;
    const g = inRange(cs, from, to);
    const t = totals(g);
    const days = daysBetween(from, to);
    const dailyAvg = t.cost / days;
    const weekdays = [];
    for (let d = from; d <= to; d = addDays(d, 1)) if (weekdayOf(d) >= 1 && weekdayOf(d) <= 5) weekdays.push(d);
    const active = [...new Set(g.map((c) => c.date))].sort();
    const mtd = sum(inRange(cs, TODAY.slice(0, 8) + '01', TODAY), (c) => c.cost);
    const span = daysBetween(since, to);
    const prevFrom = addDays(since, -span);
    const prev = name === 'all' || first > prevFrom ? null : inRange(cs, prevFrom, addDays(since, -1));
    const prevCost = prev && sum(prev, (c) => c.cost);
    const it = items(g);
    const chart = [];
    for (let d = since; d <= to; d = addDays(d, 1)) {
        const day = g.filter((c) => c.date === d);
        const split = (k) => Object.fromEntries([...group(day, k)].map(([x, y]) => [x, sum(y, (c) => c.cost)]));
        chart.push({ date: d, cost: sum(day, (c) => c.cost), model: split((c) => c.model), account: split((c) => c.account), project: split((c) => c.project), machine: split((c) => c.machine) });
    }
    const heat = [...group(g, (c) => c.weekday + ' ' + String(c.hour).padStart(2, '0'))].map(([k, y]) => ({ cell: k, cost: sum(y, (c) => c.cost), calls: y.length })).sort((a, b) => b.cost - a.cost);
    const hits = limits.filter((l) => l.status === 'rejected' && accountsInView.includes(l.account) && parts(l.ts).date >= from && parts(l.ts).date <= to);
    const plan = g.length ? planReport(g, hits) : null;
    return {
        since, from, to, span, days, total: t.cost, calls: t.calls, perCall: t.calls ? t.cost / t.calls : null,
        activeDays: active.length, calendar: active.length ? daysBetween(active[0], active.at(-1)) : 0,
        dailyAvg, workdays: weekdays.length, perWorkday: sum(g.filter((c) => weekdays.includes(c.date)), (c) => c.cost) / weekdays.length,
        // the month-end estimate (expected.md §9): this calendar month's cost so far, with the same filters, then the
        // period's daily pace for each day of the month after today
        monthEnd: mtd + dailyAvg * (daysBetween(TODAY, monthEnd) - 1),
        prevFrom: prev ? prevFrom : null, prevCost, change: prevCost ? (t.cost - prevCost) / prevCost : null,
        cache: Object.fromEntries(Object.entries(it).map(([k, v]) => [k, { cost: v, share: t.cost ? v / t.cost : 0 }])),
        saved: sum(g, (c) => c.readAtInput - c.byType.read),
        // the Sessions screen's cost by context size, the estimate cc-cost documents ("calls are not priced one by one"):
        // each archived row (a day, project, session, model, attribution and account on one machine) goes whole to the
        // bucket of its mean context; the calls per bucket are exact
        bucketsByRow: [0, 1, 2, 3].map((b) => {
            const rows = [...group(g, (c) => [c.machine, c.date, c.project, c.session, c.model, c.agent, c.skill, c.mcp, c.account, c.bg].join('|')).values()];
            const inB = rows.filter((r) => bucketOf(sum(r, (c) => c.prompt) / r.length) === b);
            return { calls: g.filter((c) => bucketOf(c.prompt) === b).length, cost: sum(inB.flat(), (c) => c.cost), costShare: sum(inB.flat(), (c) => c.cost) / t.cost };
        }),
        // the receipt's "You pay" and plan multiple, the sidebar's: the paid plans of the accounts in use in view
        paid: plan ? { price: plan.combined.price, cost: plan.combined.cost, multiple: plan.combined.multiple } : null,
        chart,
        models: dimension(g, (c) => c.model, 'model'),
        projects: dimension(g, (c) => c.project, 'project'),
        sessions: cliReports(g, from, to).sessions,
        agents: dimension(g, (c) => c.agent, 'agent'),
        skills: dimension(g, (c) => c.skill, 'skill'),
        mcp: dimension(g, (c) => c.mcp, 'mcp'),
        machines: dimension(g, (c) => c.machine, 'machine').map((m) => ({ ...m, accounts: dimension(g.filter((c) => c.machine === m.machine), (c) => c.account, 'account') })),
        accounts: ACCOUNTS.map((a) => {
            const y = g.filter((c) => c.account === a.name);
            const cost = sum(y, (c) => c.cost);
            const price = PLAN_PRICE[a.plan];
            return { account: a.name, plan: a.plan, price: price ?? null, cost, share: t.cost ? cost / t.cost : 0, multiple: plan?.accounts.find((x) => x.account === a.name)?.multiple ?? null };
        }),
        heat, busiest: heat[0]?.cell ?? null,
        hits: hits.map((h) => ({ account: h.account, machine: h.machine, type: h.type, ts: h.ts, local: localHM(Date.parse(h.ts)) })),
        plan: plan?.months ?? [],
    };
}

const accountNames = ACCOUNTS.map((a) => a.name);
const page = {
    periods: Object.fromEntries(Object.entries(PERIODS).map(([k, r]) => [k, pagePeriod(calls, r, k, accountNames)])),
    // one account picked in the sidebar: every screen shows only its calls
    work30d: pagePeriod(calls.filter((c) => c.account === 'Work'), PERIODS['30d'], '30d', ['Work']),
    // the model filter "opus" (models whose id contains it, fast included)
    opus30d: pagePeriod(calls.filter((c) => c.model.includes('opus')), PERIODS['30d'], '30d', accountNames),
    rightNow: BLOCKS.filter((b) => b.active).map((b) => ({ account: b.account, left: hm(b.minutesLeft), minutesLeft: b.minutesLeft, cost: b.cost, start: b.start, end: b.end })),
    // windows that overlap today's local day
    todayBlocks: BLOCKS.filter((b) => b.start < addDays(TODAY, 1) + ' 00:00' && b.end > TODAY + ' 00:00')
        .map((b) => ({ account: b.account, start: b.start, end: b.end, cost: b.cost, active: b.active })),
    data: {
        lastSync: localHM(Date.parse(SYNCS.laptop)), machines: Object.fromEntries(Object.entries(SYNCS).map(([m, s]) => [m, localHM(Date.parse(s))])),
        recordsFirst: FIRST_DAY, recordsLast: calls.at(-1).date,
    },
};

const filters = {
    // --account Work: only Work's calls
    accountWork: cliReports(calls.filter((c) => c.account === 'Work'), FIRST_DAY, TODAY),
    // --machine laptop
    machineLaptop: cliReports(calls.filter((c) => c.machine === 'laptop'), FIRST_DAY, TODAY),
    // --since 2026-11-01
    sinceNov: cliReports(inRange(calls, '2026-11-01', TODAY), '2026-11-01', TODAY),
    // --last 7: the last 7 calendar days, today included
    last7: cliReports(inRange(calls, addDays(TODAY, -6), TODAY), addDays(TODAY, -6), TODAY),
    // --model opus: model ids containing "opus", fast included
    modelOpus: cliReports(calls.filter((c) => c.model.includes('opus')), FIRST_DAY, TODAY),
};

const days = (m) => new Set(calls.filter((c) => c.machine === m).map((c) => c.date)).size;
const expected = {
    meta: { now: NOW, timezone: TZ, today: TODAY, syncs: SYNCS, accounts: ACCOUNTS.map(({ name, plan }) => ({ name, plan, price: PLAN_PRICE[plan] ?? null })), firstDay: FIRST_DAY },
    scanned,
    status: { machines: 2, daysWithData: { desk: days('desk'), laptop: days('laptop') }, retentionDays: 30 },
    pricing: { ...Object.fromEntries(Object.entries(RATES).map(([m, r]) => [m, r])), 'claude-haiku-5-5 over 100000': TIERS['claude-haiku-5-5'].rates, webSearchPerThousand: 10 },
    calls: calls.map(({ byType, ...c }) => ({ ...c, byType })),
    limits,
    cli: { ...cliReports(calls, FIRST_DAY, TODAY), blocks: BLOCKS },
    filters: { ...filters, blocksPersonal: BLOCKS.filter((b) => b.account === 'Personal') },
    page,
};
// ---------- the second, small fixture: limit resets and a shared hour (resets/, expected.md §10)
const RESETS_NOW = '2026-11-20T19:00:00.000Z', RESETS_SYNC = { solo: '2026-11-20T18:45:00.000Z', 'solo-two': '2026-11-20T18:50:00.000Z' };
const R = readMachines(path.join(HERE, 'resets'), { solo: ['claude'], 'solo-two': ['claude'] });
const RB = windowsOf(R.calls, R.limits, RESETS_NOW);
const rToday = parts(RESETS_NOW).date;
expected.resets = {
    meta: { now: RESETS_NOW, sync: RESETS_SYNC, account: { name: SOLO.name, plan: SOLO.plan }, today: rToday },
    calls: R.calls.map((c) => ({ id: c.id, ts: c.ts, date: c.date, hour: c.hour, cost: c.cost, tokens: c.input + c.write5m + c.write1h + c.read + c.output })),
    limits: R.limits,
    blocks: RB,
    rightNow: RB.filter((b) => b.active).map((b) => ({ account: b.account, left: hm(b.minutesLeft), minutesLeft: b.minutesLeft, cost: b.cost })),
    todayBlocks: RB.filter((b) => b.start < addDays(rToday, 1) + ' 00:00' && b.end > rToday + ' 00:00'),
    // the limit hits, once per limit period, newest last; plan and insights count them
    hits: R.limits.filter((l) => l.status === 'rejected').map((l) => ({ account: l.account, machine: l.machine, type: l.type, ts: l.ts, local: localHM(Date.parse(l.ts)) })),
    plan: planReport(R.calls, R.limits, [SOLO]),
};

fs.writeFileSync(path.join(HERE, 'expected.json'), JSON.stringify(expected, null, 1) + '\n');

// how many values a test compares (numbers and strings at the leaves, the per-call list and its inputs left out)
const leaves = (v) => (v && typeof v === 'object' ? Object.values(v).reduce((s, x) => s + leaves(x), 0) : 1);
console.log(`expected.json: ${calls.length} calls, ${limits.length} limit hits, ${BLOCKS.length} windows, ${leaves({ cli: expected.cli, filters: expected.filters, page })} values`);

// the fixture avoids money the page shows that sits on a half cent, where rounding to 2 places could go either way (the
// cost by token type of a row is only in --json, at 4 places)
const ties = [];
const walk = (v, at) => {
    if (typeof v === 'number' && !at.includes('.costs.') && /cost|total|Avg|perWorkday|monthEnd|saved|perCall|price|read|write|output|input|web/.test(at.split('.').slice(-2).join('.')) && Math.abs(((Math.abs(v) * 100) % 1) - 0.5) < 0.002)
        ties.push(`${at} = ${v}`);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, at + '.' + k);
};
walk({ cli: expected.cli, filters: expected.filters, page }, 'expected');
if (ties.length) console.log('half-cent values:\n' + ties.join('\n'));
