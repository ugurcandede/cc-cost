// The scenarios of yarn e2e:docker (run.sh makes the run id and cleans up after it). The CLI runs only inside the
// machine containers, installed from the package `npm pack` makes of a build in a container: ssh-a and ssh-b keep their
// data on a real sshd, dir-a and dir-b on a shared folder that a Dropbox-like service (dropbox.mjs) keeps in step
// between their two volumes. Transcripts are made here, so the expected totals are counted here, from the JSONL itself,
// and priced with rates written down here. Every machine runs with DO_NOT_TRACK=1 and a fake beacon-api Worker
// (worker.mjs) on its loopback, which only the analytics scenario turns statistics on for. One line per check; the exit
// code is 1 when any failed.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { en } from '../../src/i18n/en.ts';

const ROOT = path.join(import.meta.dirname, '..', '..');
const RUN = process.env.CC_COST_E2E_RUN; // run.sh's
const LABEL = ['--label', `cc-cost-e2e.run=${RUN}`];
const NET = 'cc-cost-e2e-net';
const VOL = { build: 'cc-cost-e2e-build', server: 'cc-cost-e2e-server', a: 'cc-cost-e2e-folder-a', b: 'cc-cost-e2e-folder-b' };
// pinned by digest: the images this suite was proven with
const NODE = 'node:24@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f';
const PLAYWRIGHT = 'mcr.microsoft.com/playwright:v1.66.1-noble@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199';
const SSHD = 'cc-cost-e2e-sshd';
const REMOTE = 'ssh://cc@cc-cost-e2e-server:22/data';
const HOME = '/home/node';
const FOLDER = `${HOME}/Dropbox/cc-cost`;
const CONFIG = `${HOME}/.config/cc-cost`;
const CLAUDE = `${HOME}/.claude`;
const WINDOW = 60; // cleanupPeriodDays of every machine's Claude folder
const DELAY = 5000; // the sync service's
const MACHINES = ['ssh-a', 'ssh-b', 'dir-a', 'dir-b'];
const BATCHES = '/tmp/batches.jsonl'; // what each machine's fake Worker received
const ctr = (m) => `cc-cost-e2e-${m}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fill = (s, v) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k]));

// ---------- docker

function docker(args, { input, check = true } = {}) {
    const r = spawnSync('docker', args, { input, encoding: 'utf8', maxBuffer: 1 << 28 });
    if (check && r.status !== 0) throw new Error(`docker ${args.slice(0, 4).join(' ')}…: ${r.stderr || r.stdout}`);
    return { code: r.status, out: r.stdout, err: r.stderr };
}
const dockerAsync = (args) => new Promise((resolve) => {
    const child = spawn('docker', args);
    let out = '', err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => resolve({ code, out, err }));
});

// A shell command in a container, as the machine's user unless said otherwise
const sh = (c, script, { user = 'node', input, env = {} } = {}) =>
    docker(['exec', ...(input !== undefined ? ['-i'] : []), '-u', user, ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), c, 'sh', '-c', script], { input, check: false });
const shOk = (c, script, opts) => {
    const r = sh(c, script, opts);
    if (r.code !== 0) throw new Error(`${c}: ${script}: ${r.err || r.out}`);
    return r.out;
};
// cc-cost on a machine
const ccArgs = (m, args, env = {}) => ['exec', '-u', 'node', ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), ctr(m), 'cc-cost', ...args];
const cc = (m, ...args) => docker(ccArgs(m, args), { check: false });
const ccEnv = (m, env, ...args) => docker(ccArgs(m, args, env), { check: false });
const ccAsync = (m, ...args) => dockerAsync(ccArgs(m, args));
const json = (m, ...args) => {
    const r = cc(m, ...args, '--json');
    if (r.code !== 0) throw new Error(`${m}: cc-cost ${args.join(' ')}: ${r.err}`);
    return JSON.parse(r.out);
};

// Files written from a JSON map on stdin, relative to a folder
const WRITE = `node -e 'const fs=require("fs"),p=require("path"),[d]=process.argv.slice(1);for(const[f,t]of Object.entries(JSON.parse(fs.readFileSync(0,"utf8")))){fs.mkdirSync(p.dirname(p.join(d,f)),{recursive:true});fs.writeFileSync(p.join(d,f),t)}'`;
const writeFiles = (c, dir, files, user = 'node') => shOk(c, `${WRITE} ${dir}`, { input: JSON.stringify(files), user });

// Every file under a folder of a container: relative path -> sha256
function tree(c, dir, user = 'root') {
    const out = shOk(c, `cd ${dir} 2>/dev/null && find . -type f -exec sha256sum {} + || true`, { user });
    return new Map(out.split('\n').filter(Boolean).map((l) => [l.slice(66).replace(/^\.\//, ''), l.slice(0, 64)]));
}
const serverTree = () => tree(ctr('server'), '/home/cc/data');
const folderTree = (m) => tree(ctr(m), FOLDER);
const changed = (before, after) => [...new Set([...before.keys(), ...after.keys()])].filter((f) => before.get(f) !== after.get(f)).sort();
const readFile = (c, file) => shOk(c, `cat '${file}'`, { user: 'root' });

// ---------- checks

let failed = 0, passed = 0;
function check(scenario, name, ok, detail) {
    if (ok) passed++;
    else failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${scenario}: ${name}${ok || !detail ? '' : `\n       ${detail}`}`);
    return ok;
}
const eq = (scenario, name, actual, expected) =>
    check(scenario, name, isDeepStrictEqual(actual, expected), `got ${JSON.stringify(actual)}\n       expected ${JSON.stringify(expected)}`);
const near = (a, b) => Math.abs(a - b) < 0.005;

// ---------- transcripts, and what they add up to

// The same numbers every run for the same name
function random(name) {
    let s = parseInt(createHash('sha1').update(name).digest('hex').slice(0, 8), 16);
    return () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
}
const DAY = 864e5;
const dayAgo = (n) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);
const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5'];

// One or two sessions a day from `from` to `to` days ago, 09:00–20:00 UTC, each call's first line written twice
// (a streaming partial with less output, as Claude Code does) and the last call of the first session copied into a
// file of its own (a resume)
function transcripts(name, from, to) {
    const r = random(name);
    const between = (a, b) => a + Math.floor(r() * (b - a + 1));
    const files = {};
    let resumed;
    for (let ago = from; ago >= to; ago--) {
        const day = dayAgo(ago);
        for (let s = 0, n = between(1, 2); s < n; s++) {
            const session = `${name}-${day}-${s}`;
            const project = ['api', 'web'][between(0, 1)];
            const model = MODELS[between(0, 1)];
            const lines = [];
            for (let i = 0, calls = between(2, 5); i < calls; i++) {
                const w = between(200, 2000), w5 = Math.round(w * 0.3);
                const usage = {
                    input_tokens: between(10, 300), output_tokens: between(100, 2000), cache_read_input_tokens: between(1000, 40000),
                    cache_creation_input_tokens: w, cache_creation: { ephemeral_5m_input_tokens: w5, ephemeral_1h_input_tokens: w - w5 },
                };
                const ts = `${day}T${String(9 + s * 6).padStart(2, '0')}:${String(i * 3).padStart(2, '0')}:00.000Z`;
                const line = { type: 'assistant', requestId: `req-${session}-${i}`, timestamp: ts, sessionId: session, cwd: `/work/${project}`, message: { id: `msg-${session}-${i}`, model, usage } };
                if (i === 0) lines.push({ ...line, message: { ...line.message, usage: { ...usage, output_tokens: 7 } } });
                lines.push(line);
            }
            files[`projects/-work-${project}/${session}.jsonl`] = lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
            resumed ??= { file: `projects/-work-${project}/${session}-resumed.jsonl`, line: lines.at(-1) };
        }
    }
    files[resumed.file] = JSON.stringify(resumed.line) + '\n';
    return files;
}

// The calls in JSONL as a scan must count them: one per message id and request id, the copy with the most output
function calls(files, into = new Map()) {
    for (const text of Object.values(files))
        for (const line of text.split('\n')) {
            if (!line) continue;
            const d = JSON.parse(line);
            if (d.type !== 'assistant' || !d.message?.usage) continue;
            const key = `${d.message.id}|${d.requestId}`;
            const prev = into.get(key);
            if (prev && prev.usage.output_tokens >= d.message.usage.output_tokens) continue;
            into.set(key, { model: d.message.model, day: d.timestamp.slice(0, 10), session: d.sessionId, usage: d.message.usage });
        }
    return into;
}

// $ per million tokens: input, cache write 5m, cache write 1h, cache read, output; written down from the pricing page,
// not read from cc-cost. The server's 2.0 pricing.json overrides Opus.
const LIST = { 'claude-opus-5-5': [4, 5, 8, 0.2, 20], 'claude-sonnet-5-5': [2, 2.5, 4, 0.1, 10] };
const OVERRIDE = { 'claude-opus-5-5': [5, 6.25, 10, 0.5, 25] };
const RATES = { folder: LIST, ssh: { ...LIST, ...OVERRIDE } };

function totals(callMaps, rates) {
    const t = { calls: 0, inputTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 0, outputTokens: 0, cost: 0 };
    for (const map of callMaps)
        for (const { model, usage: u } of map.values()) {
            const parts = [u.input_tokens, u.cache_creation.ephemeral_5m_input_tokens, u.cache_creation.ephemeral_1h_input_tokens, u.cache_read_input_tokens, u.output_tokens];
            t.calls++;
            t.inputTokens += parts[0];
            t.cacheWrite5mTokens += parts[1];
            t.cacheWrite1hTokens += parts[2];
            t.cacheReadTokens += parts[3];
            t.outputTokens += parts[4];
            t.cost += parts.reduce((s, n, i) => s + n * rates[model][i], 0) / 1e6;
        }
    return t;
}
const pick = (t) => ({ calls: t.calls, inputTokens: t.inputTokens, cacheWrite5mTokens: t.cacheWrite5mTokens, cacheWrite1hTokens: t.cacheWrite1hTokens, cacheReadTokens: t.cacheReadTokens, outputTokens: t.outputTokens });
const only = (map, model) => new Map([...map].filter(([, c]) => c.model === model));

// cc-cost daily --json against the calls of the machines named, priced at `rates`
function sameTotals(scenario, name, got, callMaps, rates) {
    const want = totals(callMaps, rates);
    eq(scenario, `${name}: calls and tokens`, pick(got), pick(want));
    check(scenario, `${name}: cost`, near(got.cost, want.cost), `got ${got.cost}, expected ${want.cost.toFixed(4)}`);
}

// ---------- logins

const accountId = (uuid, org) => 'a' + createHash('sha256').update(`${uuid}|${org}`).digest('hex').slice(0, 10);
const LOGIN = {
    P: { accountUuid: 'e2e-personal', organizationUuid: 'e2e-personal-org', organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_5x' },
    W: { accountUuid: 'e2e-work', organizationUuid: 'e2e-work-org', organizationType: 'claude_team', userRateLimitTier: 'default_claude_max_5x' },
};
const ID = { P: accountId(LOGIN.P.accountUuid, LOGIN.P.organizationUuid), W: accountId(LOGIN.W.accountUuid, LOGIN.W.organizationUuid) };
const NAMES = { [ID.P]: { name: 'Personal', plan: 'max5x' }, [ID.W]: { name: 'Work', plan: 'teamPremium' } };

// ---------- the state the runner keeps: each machine's calls, and which account each of ssh-b's calls belongs to

const data = {}; // machine -> Map of calls
const add = (m, files) => calls(files, (data[m] ??= new Map()));
const workOf = new Set(); // ssh-b's calls that belong to Work; the rest of its calls are Personal's
// the months a machine's calls fall in, and the month files a machine has in a tree: the same, whatever the date
const monthsOf = (map) => [...new Set([...map.values()].map((c) => c.day.slice(0, 7)))].sort();
const monthFiles = (tree, m) => [...tree.keys()].filter((f) => f.startsWith(`machines/${m}/`) && /\/\d{4}-\d\d\.cc-cost$/.test(f)).map((f) => f.slice(-15, -8)).sort();

async function push(m, files) {
    writeFiles(ctr(m), CLAUDE, files);
    add(m, files);
}

// A session made of calls at the given times, after the given session-owner records
function session(name, times, model, owners = []) {
    const lines = [];
    times.forEach((ts, i) => {
        for (const o of owners.filter((o) => o.before === i)) lines.push({ type: 'session-owner', sessionId: name, ...LOGIN[o.login] });
        const usage = { input_tokens: 100 + i, output_tokens: 500 + i, cache_read_input_tokens: 9000, cache_creation_input_tokens: 1000,
            cache_creation: { ephemeral_5m_input_tokens: 400, ephemeral_1h_input_tokens: 600 } };
        lines.push({ type: 'assistant', requestId: `req-${name}-${i}`, timestamp: ts, sessionId: name, cwd: '/work/api', message: { id: `msg-${name}-${i}`, model, usage } });
    });
    return { [`projects/-work-api/${name}.jsonl`]: lines.map((l) => JSON.stringify(l)).join('\n') + '\n' };
}
const keysOf = (files) => [...calls(files).keys()];
const containerNow = (m) => Number(shOk(ctr(m), 'date +%s%3N'));

// ---------- infrastructure

function build() {
    console.log('# build: yarn install, yarn build and npm pack in a container');
    docker(['volume', 'create', ...LABEL, VOL.build]);
    docker(['run', '--rm', ...LABEL, '--name', ctr('build'), '-v', `${ROOT}:/repo:ro`, '-v', `${VOL.build}:/build`, '-e', 'COREPACK_ENABLE_DOWNLOAD_PROMPT=0', NODE, 'sh', '-c',
        'set -e; cd /repo; tar --exclude=./node_modules --exclude=./dist --exclude=./.git --exclude=./.superpowers --exclude=./.idea -cf - . | tar -C /build -xf -; ' +
        'cd /build; corepack enable; yarn install --immutable >/tmp/install.log 2>&1 || { cat /tmp/install.log; exit 1; }; ' +
        // released as 3: package.json keeps 2.0.0 until the release, and doctor rightly calls a 2.x hook old
        `node -e 'const f="package.json",p=JSON.parse(require("fs").readFileSync(f));if(+p.version.split(".")[0]<3)require("fs").writeFileSync(f,JSON.stringify({...p,version:"3.0.0"},null,2))'; ` +
        'yarn build; ' +
        'mkdir -p pack; npm pack --ignore-scripts --silent --pack-destination pack >/dev/null; ls pack']);
}

function machine(m) {
    const folder = m === 'dir-a' ? VOL.a : m === 'dir-b' ? VOL.b : undefined;
    docker(['run', '-d', ...LABEL, '--name', ctr(m), '--hostname', m, '--network', NET, '-v', `${VOL.build}:/build:ro`,
        ...(folder ? ['-v', `${folder}:${HOME}/Dropbox`] : []),
        ...['HOME=' + HOME, `XDG_CONFIG_HOME=${HOME}/.config`, `CLAUDE_CONFIG_DIR=${CLAUDE}`, 'CC_COST_TASK=cc-cost-e2e', 'TZ=UTC', 'NO_COLOR=1',
            'DO_NOT_TRACK=1', 'CC_COST_ANALYTICS_URL=http://127.0.0.1:8787/v1/events'].flatMap((e) => ['-e', e]),
        NODE, 'sleep', 'infinity']);
    docker(['exec', '-d', '-u', 'node', ctr(m), 'node', '/build/scripts/e2e/worker.mjs', BATCHES]);
    shOk(ctr(m), `npm i -g --offline --no-audit --no-fund /build/pack/*.tgz >/dev/null && mkdir -p ${HOME}/.ssh ${CLAUDE}/projects ${HOME}/Dropbox && chown -R node:node ${HOME}`, { user: 'root' });
    shOk(ctr(m), `ssh-keygen -q -t ed25519 -N '' -C ${m} -f ${HOME}/.ssh/id_ed25519 && chmod 600 ${HOME}/.ssh/id_ed25519`);
    writeFiles(ctr(m), CLAUDE, { 'settings.json': JSON.stringify({ cleanupPeriodDays: WINDOW }, null, 2) + '\n' });
}

function server(keys) {
    docker(['build', '-q', '-t', SSHD, ...LABEL, path.join(ROOT, 'scripts', 'sshd')]);
    docker(['run', '-d', ...LABEL, '--name', ctr('server'), '--hostname', 'cc-cost-e2e-server', '--network', NET, '-v', `${VOL.server}:/home/cc/data`, '-e', `KEY=${keys}`, SSHD]);
}
async function serverUp() {
    shOk(ctr('server'), 'chown -R cc:cc /home/cc/data', { user: 'root' });
    for (let i = 0; i < 100; i++) {
        if (/Server listening/.test(docker(['logs', ctr('server')], { check: false }).err)) return;
        await sleep(100);
    }
    throw new Error('sshd did not start');
}

// Until the sync service has had nothing to do for a while
async function synced() {
    await sleep(500);
    for (let i = 0; i < 240; i++) {
        const r = sh(ctr('dropbox'), 'cat /tmp/state', { user: 'root' });
        if (r.code === 0 && JSON.parse(r.out).idle >= 8) return;
        await sleep(250);
    }
    throw new Error('the sync service did not settle');
}

// A cc-cost command left running in a machine; its output and exit code land in /tmp/<name>.*
function background(m, name, args) {
    docker(['exec', '-d', '-u', 'node', ctr(m), 'sh', '-c', `cc-cost ${args} > /tmp/${name}.out 2> /tmp/${name}.err; echo $? > /tmp/${name}.code`]);
}
async function waitFor(m, file, re, seconds) {
    for (let i = 0; i < seconds * 10; i++) {
        const r = sh(ctr(m), `cat ${file} 2>/dev/null`);
        const found = re.exec(r.out);
        if (found) return found;
        await sleep(100);
    }
    return undefined;
}
// The page in Chromium, in the Playwright image: from a folder volume (file://), or in a machine's network namespace
function page(url, { network, volume } = {}) {
    const r = docker(['run', '--rm', ...LABEL, '--shm-size=1g', ...(network ? ['--network', `container:${network}`] : ['--network', 'none']),
        '-v', `${VOL.build}:/build:ro`, ...(volume ? ['-v', `${volume}:/data:ro`] : []), PLAYWRIGHT, 'node', '/build/scripts/e2e/page.mjs', url], { check: false });
    if (r.code !== 0) throw new Error(`page ${url}: ${r.err}`);
    return JSON.parse(r.out.trim().split('\n').at(-1));
}
const usd = (n) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---------- scenarios

const OLD = { 'ssh-a': [120, 95], 'old-laptop': [130, 100], 'dir-a': [110, 92], 'old-desktop': [125, 100] };
const PRICING_JSON = {
    date: '2026-12-01T06:00:00.000Z', source: 'https://platform.claude.com/docs/en/about-claude/pricing.md',
    models: { ...LIST, 'claude-haiku-5-5': [0.1, 0.125, 0.2, 0.01, 0.5] }, fast: {}, webSearch: 0.01, overrides: OVERRIDE,
};
const sshMachines = () => [data['ssh-a'], data['ssh-b'], data['old-laptop']].filter(Boolean);

async function main() {
    const today = new Date().toISOString().slice(0, 10);
    docker(['network', 'create', '--internal', ...LABEL, NET]);
    for (const v of [VOL.server, VOL.a, VOL.b]) docker(['volume', 'create', ...LABEL, v]);
    build();
    console.log('# machines, the server and the 2.0 data');
    for (const m of MACHINES) machine(m);
    server(MACHINES.map((m) => shOk(ctr(m), `cat ${HOME}/.ssh/id_ed25519.pub`).trim()).join('\n'));

    // 2.0's data, by 2.0's writer: ssh-a's and a retired laptop's on the server, with 2.0's pricing.json; dir-a's and a
    // retired desktop's in the shared folder (both copies, as Dropbox left them). Their days are older than the cleanup
    // window, and their transcripts are gone since.
    const seed = {};
    for (const [m, [from, to]] of Object.entries(OLD)) {
        const files = transcripts(`${m}-old`, from, to);
        const login = { 'ssh-a': LOGIN.P, 'dir-a': LOGIN.W }[m];
        for (const [f, text] of Object.entries({ ...files, ...(login && { '.claude.json': JSON.stringify({ oauthAccount: login }) }) })) seed[`claude-${m}/${f}`] = text;
        add(m, files);
    }
    docker(['run', '--rm', '-i', ...LABEL, '--network', 'none', '-v', `${VOL.build}:/build:ro`, '-v', `${VOL.server}:/seed/server`, '-v', `${VOL.a}:/seed/a`, '-v', `${VOL.b}:/seed/b`,
        NODE, 'sh', '-c', `set -e; ${WRITE} /seed/claude; ` +
        `for m in ${Object.keys(OLD).join(' ')}; do mkdir -p /seed/claude/claude-$m/projects; done; cd /build/scripts/e2e; ` +
        'node seed.mjs /seed/server ssh-a=/seed/claude/claude-ssh-a old-laptop=/seed/claude/claude-old-laptop; ' +
        'node seed.mjs /seed/a/cc-cost dir-a=/seed/claude/claude-dir-a old-desktop=/seed/claude/claude-old-desktop; ' +
        `printf '%s' '${JSON.stringify(PRICING_JSON)}' > /seed/server/pricing.json; ` +
        'cp -a /seed/a/. /seed/b/; chown -R 1000:1000 /seed/a /seed/b'], { input: JSON.stringify(seed) });
    await serverUp();
    docker(['run', '-d', ...LABEL, '--name', ctr('dropbox'), '--network', 'none', '-u', '1000:1000', '-v', `${ROOT}:/repo:ro`, '-v', `${VOL.a}:/a`, '-v', `${VOL.b}:/b`,
        NODE, 'node', '/repo/scripts/e2e/dropbox.mjs', String(DELAY), '/tmp/state', '/a=dir-a', '/b=dir-b']);

    // Today's transcripts: 40 days, inside the cleanup window. ssh-b's Claude folder is logged in to Work and holds a
    // session whose login changed to Personal half-way (two session-owner records).
    for (const m of MACHINES) await push(m, transcripts(m, 40, 1));
    const switched = session('ssh-b-switch', [10, 11, 12, 13, 14].map((h) => `${dayAgo(2)}T${h}:30:00.000Z`), 'claude-sonnet-5-5',
        [{ before: 0, login: 'W' }, { before: 3, login: 'P' }]);
    await push('ssh-b', switched);
    for (const k of [...data['ssh-b'].keys()]) workOf.add(k);
    for (const k of keysOf(switched).slice(3)) workOf.delete(k);
    for (const [m, login] of [['ssh-a', 'P'], ['ssh-b', 'W'], ['dir-a', 'W']]) writeFiles(ctr(m), CLAUDE, { '.claude.json': JSON.stringify({ oauthAccount: LOGIN[login] }) });
    // 2.0's configs on the machines that ran it (2.0 wrote the server in scp's form), names for the accounts on ssh-b
    writeFiles(ctr('ssh-a'), CONFIG, { 'config.json': JSON.stringify({ lang: 'en', remote: 'cc@cc-cost-e2e-server:data', accounts: { [ID.P]: NAMES[ID.P] } }) });
    writeFiles(ctr('dir-a'), CONFIG, { 'config.json': JSON.stringify({ lang: 'en', syncDir: FOLDER, accounts: { [ID.W]: NAMES[ID.W] } }) });
    writeFiles(ctr('ssh-b'), CONFIG, { 'config.json': JSON.stringify({ accounts: NAMES }) });

    // ---------- 1. the first run on 2.0 data
    let S = '1 first run on 2.0 data (SSH)';
    for (const m of ['ssh-a', 'ssh-b']) {
        eq(S, `${m}: config set remote`, cc(m, 'config', 'set', 'remote', REMOTE, '--offline').code, 0);
        const st = json(m, 'status', '--offline');
        eq(S, `${m}: status shows the server`, [st.remote, st.syncDir], [REMOTE, '']);
    }
    let before = serverTree();
    let r = cc('ssh-a', 'setup', '--yes', '--offline', '--no-color');
    check(S, 'ssh-a: setup --yes exits 0', r.code === 0, r.err);
    check(S, 'ssh-a: setup warns that no scheduler is there', r.out.includes(fill(en.setup.scheduleFailed, { reason: en.setup.noSystemctl })), r.out);
    check(S, 'ssh-a: setup adds the hook', r.out.includes(fill(en.setup.hookAdded, { file: `${CLAUDE}/settings.json` })), r.out);
    let after = serverTree();
    const oldA = [...before.keys()].filter((f) => /^machines\/ssh-a(\.json|\/)/.test(f));
    eq(S, 'ssh-a: its 2.0 files are gone from machines/', [...after.keys()].filter((f) => /^machines\/ssh-a(\.json|\/.*\.json)$/.test(f)), []);
    eq(S, `ssh-a: its 2.0 files are kept in backup/${today}/`, oldA.map((f) => after.get(`backup/${today}/${f}`)), oldA.map((f) => before.get(f)));
    eq(S, 'ssh-a: header and months in the 3.0 form', [after.has('machines/ssh-a.cc-cost'), monthFiles(after, 'ssh-a')], [true, monthsOf(data['ssh-a'])]);
    eq(S, 'the retired 2.0 machine is left as it was', [...after].filter(([f]) => f.startsWith('machines/old-laptop')), [...before].filter(([f]) => f.startsWith('machines/old-laptop')));
    check(S, "pricing.json's overrides carried into pricing.cc-cost", /claude-opus-5-5":\[5,6.25,10,0.5,25\]/.test(readFile(ctr('server'), '/home/cc/data/pricing.cc-cost')));
    check(S, 'the page is on the server', after.has('dashboard.html'));
    sameTotals(S, 'ssh-a: daily --json', json('ssh-a', 'daily', '--offline').totals, [data['ssh-a'], data['old-laptop']], RATES.ssh);

    S = '1 first run on 2.0 data (shared folder)';
    // both at once: both add themselves to the shared machines/index.cc-cost within the sync service's delay
    const [ra, rb] = await Promise.all([ccAsync('dir-a', 'setup', '--yes', '--offline', '--no-color', '--sync-dir', FOLDER), ccAsync('dir-b', 'setup', '--yes', '--offline', '--no-color', '--sync-dir', FOLDER)]);
    check(S, 'dir-a: setup --yes exits 0', ra.code === 0, ra.err);
    check(S, 'dir-b: setup --yes exits 0', rb.code === 0, rb.err);
    for (const m of ['dir-a', 'dir-b']) eq(S, `${m}: status shows the folder`, [json(m, 'status', '--offline').syncDir, json(m, 'status', '--offline').remote], [FOLDER, '']);
    await synced();
    const fa = folderTree('dir-a');
    eq(S, 'dir-a: its 2.0 files are gone', [...fa.keys()].filter((f) => /^machines\/dir-a(\.json|\/.*\.json)$/.test(f)), []);
    check(S, `dir-a: its 2.0 files are kept in backup/${today}/`, fa.has(`backup/${today}/machines/dir-a.json`));
    eq(S, 'both copies of the folder agree after the delay', [...folderTree('dir-b')].sort(), [...fa].sort());

    // ---------- 2. two machines, one store
    S = '2 two machines, one store';
    before = serverTree();
    r = cc('ssh-b', 'setup', '--yes', '--offline', '--no-color');
    check(S, 'ssh-b: setup --yes exits 0', r.code === 0, r.err);
    after = serverTree();
    eq(S, 'ssh-b wrote only its own files and the index', changed(before, after).filter((f) => !/^machines\/ssh-b(\.cc-cost$|\/)/.test(f)), ['machines/index.cc-cost']);
    before = after;
    eq(S, 'ssh-a: sync exits 0', cc('ssh-a', 'sync', '--offline').code, 0);
    eq(S, 'ssh-a wrote only its own files', changed(before, serverTree()).filter((f) => !/^machines\/ssh-a(\.cc-cost$|\/)/.test(f)), []);
    for (const m of ['ssh-a', 'ssh-b']) {
        sameTotals(S, `${m}: daily --json shows every machine`, json(m, 'daily', '--offline', '--no-sync').totals, sshMachines(), RATES.ssh);
        eq(S, `${m}: machines`, json(m, 'machines', '--offline', '--no-sync').machines.map((x) => x.machine).sort(), ['old-laptop', 'ssh-a', 'ssh-b']);
    }
    eq(S, 'status lists the machines', json('ssh-b', 'status', '--offline').machines.map((x) => x.name).sort(), ['old-laptop', 'ssh-a', 'ssh-b']);
    let st = json('ssh-b', 'status', '--offline');
    eq(S, 'status: no schedule in a container, the hook in place', [st.schedule, st.hook, st.hookThis], [false, true, true]);
    // a session ends: Claude Code runs the hook's command with a shell, the session on stdin
    await push('ssh-a', session('ssh-a-hook', [1, 2].map((i) => `${dayAgo(1)}T21:0${i}:00.000Z`), 'claude-sonnet-5-5'));
    const hook = JSON.parse(readFile(ctr('ssh-a'), `${CLAUDE}/settings.json`)).hooks.SessionEnd[0].hooks[0].command;
    r = sh(ctr('ssh-a'), hook, { input: JSON.stringify({ hook_event_name: 'SessionEnd', session_id: 'ssh-a-hook', reason: 'exit' }) });
    eq(S, "the SessionEnd hook's command syncs, quietly", [r.code, r.out, r.err], [0, '', '']);
    sameTotals(S, 'with the ended session', json('ssh-b', 'daily', '--offline', '--no-sync').totals, sshMachines(), RATES.ssh);
    // no scheduler in a container: setup could not add the schedule, and doctor notes it
    eq(S, 'doctor (server): no schedule, the retired 2.0 machine and the backup, nothing else', json('ssh-b', 'doctor', '--offline').map((d) => `${d.level} ${d.check} ${d.machine ?? ''}`),
        ['note noSchedule ', 'warning oldForm old-laptop', 'note backup ']);
    eq(S, 'doctor: no schedule can be added in a container, and it says why', json('ssh-b', 'doctor', '--offline').find((d) => d.check === 'noSchedule').action,
        fill(en.doctor.noSchedulerDo, { reason: en.setup.noSystemctl }));

    await synced();
    let snapA = folderTree('dir-a');
    eq(S, 'dir-a: sync exits 0', cc('dir-a', 'sync', '--offline').code, 0);
    // the index too: the one the sync service kept (dir-a's) does not list dir-b
    eq(S, 'dir-a wrote only its own files and the index', changed(snapA, folderTree('dir-a')).filter((f) => !/^machines\/dir-a(\.cc-cost$|\/)/.test(f)), ['machines/index.cc-cost']);
    snapA = folderTree('dir-b');
    eq(S, 'dir-b: sync exits 0', cc('dir-b', 'sync', '--offline').code, 0);
    eq(S, 'dir-b wrote only its own files and the index', changed(snapA, folderTree('dir-b')).filter((f) => !/^machines\/dir-b(\.cc-cost$|\/)/.test(f)), ['machines/index.cc-cost']);
    await synced();
    const folderMachines = () => [data['dir-a'], data['dir-b'], data['old-desktop']];
    for (const m of ['dir-a', 'dir-b']) {
        sameTotals(S, `${m}: daily --json shows every machine after the delay`, json(m, 'daily', '--offline', '--no-sync').totals, folderMachines(), RATES.folder);
        eq(S, `${m}: machines`, json(m, 'machines', '--offline', '--no-sync').machines.map((x) => x.machine).sort(), ['dir-a', 'dir-b', 'old-desktop']);
    }
    const conflicts = [...folderTree('dir-a').keys()].filter((f) => f.includes('conflicted copy'));
    check(S, 'the sync service kept a conflicted copy of the index', conflicts.length === 1 && conflicts[0].startsWith('machines/index (dir-b'), conflicts.join(', '));
    eq(S, 'doctor (folder): no schedule, the retired 2.0 machine, the conflicted copy and the backup', json('dir-a', 'doctor', '--offline').map((d) => `${d.level} ${d.check} ${d.machine ?? d.file ?? ''}`),
        ['note noSchedule ', 'warning oldForm old-desktop', `warning conflict ${conflicts[0]}`, 'note backup ']);
    eq(S, 'doctor (folder): the copy is of the index', json('dir-a', 'doctor', '--offline').find((d) => d.check === 'conflict').title,
        fill(en.doctor.conflicts.one, { file: 'machines/index.cc-cost' }));
    r = cc('dir-a', 'daily', '--offline', '--no-sync');
    eq(S, 'reports name no problem with the conflicted copy', r.err, '');

    // ---------- accounts
    S = 'accounts';
    const split = () => json('ssh-b', 'accounts', '--by-machine', '--offline', '--no-sync').accounts
        .filter((a) => a.machine === 'ssh-b').map((a) => [a.account, a.calls]).sort();
    const want = () => {
        const work = [...data['ssh-b'].keys()].filter((k) => workOf.has(k)).length;
        return [['Personal', data['ssh-b'].size - work], ['Work', work]].sort();
    };
    eq(S, "ssh-b: a session whose login changed half-way is split between the two accounts", split(), want());
    // the folder logged in to Personal between two syncs: what follows is Personal's, what came before stays Work's
    writeFiles(ctr('ssh-b'), CLAUDE, { '.claude.json': JSON.stringify({ oauthAccount: LOGIN.P }) });
    // its calls after the last sync and before the next, by the container's clock
    const t0 = containerNow('ssh-b');
    await sleep(1500);
    await push('ssh-b', session('ssh-b-after', [1, 2, 3].map((i) => new Date(t0 + i * 200).toISOString()), 'claude-opus-5-5'));
    eq(S, 'ssh-b: sync exits 0', cc('ssh-b', 'sync', '--offline').code, 0);
    eq(S, 'ssh-b: a login changed between two syncs counts from then on', split(), want());
    eq(S, 'ssh-a: all of it Personal', json('ssh-a', 'accounts', '--by-machine', '--offline', '--no-sync').accounts.filter((a) => a.machine === 'ssh-a').map((a) => [a.account, a.calls]),
        [['Personal', data['ssh-a'].size]]);

    // ---------- 3. locks and concurrent syncs
    S = '3 locks and concurrent syncs';
    const stamp = () => shOk(ctr('ssh-b'), 'date -u +%Y-%m-%dT%H:%M:%S.000Z').trim();
    shOk(ctr('ssh-b'), `printf %s ${stamp()} > ${CONFIG}/sync.lock`);
    before = serverTree();
    r = cc('ssh-b', 'daily', '--offline');
    check(S, 'a fresh sync.lock: daily exits 0', r.code === 0, r.err);
    check(S, 'a fresh sync.lock: says a sync is running', r.err.includes(en.syncRunning), r.err);
    eq(S, 'a fresh sync.lock: nothing written', changed(before, serverTree()), []);
    shOk(ctr('ssh-b'), `rm ${CONFIG}/sync.lock && printf %s ${stamp()} > ${CONFIG}/rename.lock`);
    const cfg = readFile(ctr('ssh-b'), `${CONFIG}/config.json`);
    r = cc('ssh-b', 'config', 'set', 'machine', 'x', '--offline');
    check(S, 'a fresh rename.lock: config set machine exits 1', r.code === 1, r.err);
    check(S, 'a fresh rename.lock: says a rename is running', r.err.includes(en.renameBusy), r.err);
    eq(S, 'a fresh rename.lock: the config is unchanged', readFile(ctr('ssh-b'), `${CONFIG}/config.json`), cfg);
    shOk(ctr('ssh-b'), `rm ${CONFIG}/rename.lock`);
    const all = await Promise.all([...MACHINES, 'ssh-a', 'dir-b'].map((m) => ccAsync(m, 'sync', '--offline')));
    eq(S, 'six syncs at once (two on ssh-a, two on dir-b) all exit 0', all.map((x) => x.code), [0, 0, 0, 0, 0, 0]);
    await synced();
    after = serverTree();
    check(S, 'both SSH headers present', after.has('machines/ssh-a.cc-cost') && after.has('machines/ssh-b.cc-cost'));
    eq(S, 'nothing half-written on the server', [...after.keys()].filter((f) => /\.tmp$|(^|\/)\.incoming-/.test(f)), []);
    eq(S, 'nothing half-written in the folders', [...folderTree('dir-a').keys(), ...folderTree('dir-b').keys()].filter((f) => /\.tmp$/.test(f)), []);
    eq(S, 'no lock left behind', MACHINES.map((m) => sh(ctr(m), `ls ${CONFIG}/*.lock 2>/dev/null`).out), ['', '', '', '']);
    sameTotals(S, 'SSH totals intact', json('ssh-a', 'daily', '--offline', '--no-sync').totals, sshMachines(), RATES.ssh);
    sameTotals(S, 'folder totals intact', json('dir-b', 'daily', '--offline', '--no-sync').totals, folderMachines(), RATES.folder);

    // ---------- 4. a connection that breaks during the write
    S = '4 broken connection';
    shOk(ctr('ssh-b'), `mkdir -p ${HOME}/cut && cp /build/scripts/e2e/ssh-cut.sh ${HOME}/cut/ssh && chmod +x ${HOME}/cut/ssh`);
    await push('ssh-b', session('ssh-b-late', [1, 2].map((i) => `${dayAgo(1)}T22:0${i}:00.000Z`), 'claude-sonnet-5-5'));
    before = serverTree();
    r = docker(ccArgs('ssh-b', ['sync', '--offline'], { PATH: `${HOME}/cut:/usr/local/bin:/usr/bin:/bin` }), { check: false });
    check(S, 'the sync exits 1', r.code === 1, `${r.code} ${r.err}`);
    check(S, "with ssh's message", r.err.includes('Broken pipe') && r.err.includes(fill(en.remoteFailed, { remote: REMOTE, reason: '' }).trim()), r.err);
    eq(S, 'the server is byte for byte as before', changed(before, serverTree()), []);
    eq(S, 'no lock left behind', sh(ctr('ssh-b'), `ls ${CONFIG}/*.lock 2>/dev/null`).out, '');
    eq(S, 'the next sync completes', cc('ssh-b', 'sync', '--offline').code, 0);
    sameTotals(S, 'with the new calls', json('ssh-b', 'daily', '--offline', '--no-sync').totals, sshMachines(), RATES.ssh);

    // ---------- 5. rename and forget
    S = '5 rename and forget';
    const total0 = json('ssh-a', 'daily', '--offline', '--no-sync').totals;
    const id0 = JSON.parse(readFile(ctr('ssh-a'), `${CONFIG}/config.json`)).machineId;
    r = cc('ssh-a', 'config', 'set', 'machine', 'ssh-a2', '--offline');
    check(S, 'config set machine exits 0', r.code === 0, r.err);
    after = serverTree();
    eq(S, "the old name's files are gone", [...after.keys()].filter((f) => /^machines\/ssh-a(\.|\/)/.test(f)), []);
    eq(S, 'the new name has the header, months and prices file', [after.has('machines/ssh-a2.cc-cost'), after.has('machines/ssh-a2/prices.cc-cost'), monthFiles(after, 'ssh-a2')],
        [true, true, monthsOf(data['ssh-a'])]);
    const conf = JSON.parse(readFile(ctr('ssh-a'), `${CONFIG}/config.json`));
    eq(S, 'the config has the new name and the same id', [conf.machine, conf.machineId, conf.renaming], ['ssh-a2', id0, undefined]);
    eq(S, 'totals unchanged by the rename', json('ssh-b', 'daily', '--offline', '--no-sync').totals, total0);
    eq(S, 'a sync after it keeps the new name', [cc('ssh-a', 'sync', '--offline').code, [...serverTree().keys()].filter((f) => /^machines\/ssh-a(\.|\/)/.test(f))], [0, []]);
    data['ssh-a2'] = data['ssh-a'];
    delete data['ssh-a'];
    r = cc('ssh-b', 'forget', 'ssh-b', '--yes', '--offline');
    check(S, "forget refuses this machine's own name", r.code === 1, r.err);
    before = serverTree();
    r = cc('ssh-b', 'forget', 'old-laptop', '--yes', '--offline');
    check(S, 'forget old-laptop exits 0', r.code === 0, r.err);
    after = serverTree();
    eq(S, "forget removes the machine's files and lists it no more", changed(before, after),
        [...[...before.keys()].filter((f) => /^machines\/old-laptop(\.json|\/)/.test(f)), 'machines/index.cc-cost'].sort());
    check(S, 'the index no longer names it', !readFile(ctr('server'), '/home/cc/data/machines/index.cc-cost').includes('old-laptop'));
    delete data['old-laptop'];
    const sshNow = () => [data['ssh-a2'], data['ssh-b']];
    sameTotals(S, "totals without the forgotten machine's", json('ssh-a', 'daily', '--offline', '--no-sync').totals, sshNow(), RATES.ssh);
    // old-laptop was the last machine in the 2.0 form: 2.0's list of machines and pricing.json can go
    eq(S, "doctor: only the notes on the schedule, the backup and 2.0's leftovers", json('ssh-a', 'doctor', '--offline').map((d) => [d.level, d.check, d.file].filter(Boolean).join(' ')),
        ['note noSchedule', 'note backup', 'note leftover machines/index.json', 'note leftover pricing.json']);

    // ---------- 6. the page
    S = '6 page';
    eq(S, 'dir-b: sync (the index lists every machine)', cc('dir-b', 'sync', '--offline').code, 0);
    await synced();
    let shown = page('file:///data/cc-cost/dashboard.html', { volume: VOL.a });
    const newForm = json('dir-a', 'daily', '--offline', '--no-sync', '--machine', 'dir-a,dir-b').totals;
    eq(S, "file:// in Chromium: the total is daily --json's for the machines in the 3.0 form", shown.total, usd(newForm.cost));
    eq(S, 'file://: the machines', shown.machines, ['dir-a', 'dir-b']);
    eq(S, 'file://: the 2.0 machine is named, nothing else', shown.notices, [fill(en.dash.notice.old, { machine: 'old-desktop' })]);
    eq(S, 'file://: no page error', shown.errors, []);

    shOk(ctr('ssh-a'), 'touch /tmp/marker && sleep 1');
    background('ssh-a', 'report', 'report --no-open --offline');
    const served = await waitFor('ssh-a', '/tmp/report.out', /http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]+\/\?serve=1/, 30);
    if (check(S, 'report --no-open prints its address', !!served, sh(ctr('ssh-a'), 'cat /tmp/report.out /tmp/report.err').out)) {
        shown = page(served[0], { network: ctr('ssh-a') });
        const closed = Date.now();
        eq(S, "SSH, from memory: the total is daily --json's", shown.total, usd(json('ssh-a', 'daily', '--offline', '--no-sync').totals.cost));
        eq(S, 'SSH: the machines', shown.machines, ['ssh-a2', 'ssh-b']);
        eq(S, 'SSH: no notice, no page error', [shown.notices, shown.errors], [[], []]);
        const code = await waitFor('ssh-a', '/tmp/report.code', /^\d+/, 15);
        check(S, 'the report exits 0 within 10 s of the page closing', code?.[0] === '0' && Date.now() - closed < 10_000, `${code?.[0]} after ${Date.now() - closed} ms`);
        check(S, 'the server holds dashboard.html', serverTree().has('dashboard.html'));
        eq(S, 'nothing written on the machine: no dashboard.html, no file in its home or temp', sh(ctr('ssh-a'),
            `find ${HOME} /tmp -type f -newer /tmp/marker ! -path /tmp/report.out ! -path /tmp/report.err ! -path /tmp/report.code; find / -xdev -name dashboard.html ! -path '/build/*' ! -path '/usr/local/lib/node_modules/*' 2>/dev/null`).out, '');
    }

    background('ssh-a', 'keep', 'report --keep --no-open --offline');
    const kept = await waitFor('ssh-a', '/tmp/keep.out', /http:\/\/127\.0\.0\.1:47210\/[0-9a-f]{32}\//, 30);
    if (check(S, 'report --keep prints its address on port 47210', !!kept, sh(ctr('ssh-a'), 'cat /tmp/keep.out /tmp/keep.err').out)) {
        const first = page(kept[0], { network: ctr('ssh-a') });
        eq(S, "--keep: the total is daily --json's", first.total, usd(json('ssh-a', 'daily', '--offline', '--no-sync').totals.cost));
        await push('ssh-b', session('ssh-b-keep', [1, 2, 3].map((i) => `${dayAgo(1)}T23:0${i}:00.000Z`), 'claude-opus-5-5'));
        eq(S, 'ssh-b: sync exits 0', cc('ssh-b', 'sync', '--offline').code, 0);
        const second = page(kept[0], { network: ctr('ssh-a') });
        const now = json('ssh-a', 'daily', '--offline', '--no-sync').totals.cost;
        check(S, "--keep: a reload after another machine's sync shows the new total", second.total === usd(now) && second.total !== first.total, `${first.total} -> ${second.total}, CLI ${usd(now)}`);
        check(S, '--keep: still serving after the page closed', !sh(ctr('ssh-a'), 'cat /tmp/keep.code 2>/dev/null').out);
        shOk(ctr('ssh-a'), "pkill -INT -f '^node .*report --keep'");
        const code = await waitFor('ssh-a', '/tmp/keep.code', /^\d+/, 10);
        check(S, '--keep: Ctrl-C (SIGINT) ends it', !!code && sh(ctr('ssh-a'), "pgrep -f '^node .*report' || true").out === '', code?.[0]);
    }

    // ---------- 7. prices
    S = '7 prices';
    const sshPrices = json('ssh-a', 'pricing', '--offline');
    eq(S, "SSH: 2.0's pricing.json's table, with its overrides", [sshPrices.source, sshPrices.date, sshPrices.overrides], [PRICING_JSON.source, PRICING_JSON.date, OVERRIDE]);
    check(S, "SSH: the table carried into the machine's prices file for the page", readFile(ctr('server'), '/home/cc/data/machines/ssh-a2/prices.cc-cost').includes(PRICING_JSON.date));
    const folderPrices = json('dir-a', 'pricing', '--offline');
    eq(S, 'folder: the bundled table, no overrides', [folderPrices.source, folderPrices.overrides], ['bundled', undefined]);
    for (const [store, m, maps] of [['ssh', 'ssh-b', sshNow()], ['folder', 'dir-b', folderMachines()]])
        for (const model of MODELS)
            sameTotals(S, `${store}: ${model} at the written-down rate${store === 'ssh' && OVERRIDE[model] ? ' (override)' : ''}`,
                json(m, 'daily', '--offline', '--no-sync', '--model', model).totals, maps.map((x) => only(x, model)), RATES[store]);

    // ---------- 9. a machine changing stores
    S = '9 mixed: folder -> SSH -> folder';
    const idA = JSON.parse(readFile(ctr('dir-a'), `${CONFIG}/config.json`)).machineId;
    r = cc('dir-a', 'config', 'set', 'remote', REMOTE, '--offline');
    check(S, 'dir-a: config set remote moves its data', r.code === 0 && r.out.includes(fill(en.move.keptFolder, { from: FOLDER, machine: 'dir-a' })), r.out + r.err);
    eq(S, 'the machine id is unchanged', JSON.parse(readFile(ctr('dir-a'), `${CONFIG}/config.json`)).machineId, idA);
    after = serverTree();
    eq(S, "dir-a's months on the server, history older than the window included", [...after.keys()].filter((f) => f.startsWith('machines/dir-a/') && f !== 'machines/dir-a/prices.cc-cost').map((f) => f.slice(15, 22)).sort(), monthsOf(data['dir-a']));
    sameTotals(S, 'no duplicate rows on the server', json('ssh-b', 'daily', '--offline', '--no-sync', '--machine', 'dir-a').totals, [data['dir-a']], RATES.ssh);
    check(S, 'the folder keeps its copy', folderTree('dir-a').has('machines/dir-a.cc-cost'));
    eq(S, 'dir-a: sync over SSH exits 0', cc('dir-a', 'sync', '--offline').code, 0);
    sameTotals(S, 'after a sync over SSH, still no duplicates', json('dir-a', 'daily', '--offline', '--no-sync', '--machine', 'dir-a').totals, [data['dir-a']], RATES.ssh);
    r = cc('dir-a', 'config', 'set', 'remote', '', '--offline');
    check(S, 'config set remote "" moves it back to its folder', r.code === 0, r.out + r.err);
    eq(S, 'config set syncDir to the same folder exits 0', cc('dir-a', 'config', 'set', 'syncDir', FOLDER, '--offline').code, 0);
    eq(S, 'the machine id is still unchanged', JSON.parse(readFile(ctr('dir-a'), `${CONFIG}/config.json`)).machineId, idA);
    check(S, 'the server keeps its copy', serverTree().has('machines/dir-a.cc-cost'));
    sameTotals(S, 'no duplicate rows in the folder', json('dir-a', 'daily', '--offline', '--no-sync', '--machine', 'dir-a').totals, [data['dir-a']], RATES.folder);

    S = '9 mixed: SSH -> folder';
    const idB = JSON.parse(readFile(ctr('ssh-b'), `${CONFIG}/config.json`)).machineId;
    r = cc('ssh-b', 'config', 'set', 'remote', '', '--offline');
    check(S, 'ssh-b: config set remote "" moves its data to the local folder', r.code === 0 && r.out.includes(fill(en.move.keptRemote, { from: REMOTE, machine: 'ssh-b', header: 'machines/ssh-b.cc-cost' })), r.out + r.err);
    r = cc('ssh-b', 'config', 'set', 'syncDir', `${HOME}/shared`, '--offline');
    check(S, 'config set syncDir moves it on to the new folder', r.code === 0 && sh(ctr('ssh-b'), `test -f ${HOME}/shared/machines/ssh-b.cc-cost`).code === 0, r.out + r.err);
    eq(S, 'the machine id is unchanged', JSON.parse(readFile(ctr('ssh-b'), `${CONFIG}/config.json`)).machineId, idB);
    check(S, 'the server and the local folder keep their copies', serverTree().has('machines/ssh-b.cc-cost') && sh(ctr('ssh-b'), `test -f ${CONFIG}/data/machines/ssh-b.cc-cost`).code === 0);
    sameTotals(S, 'its history, without duplicates', json('ssh-b', 'daily', '--offline').totals, [data['ssh-b']], RATES.folder);

    // ---------- 10. anonymous statistics
    S = '10 analytics';
    const received = (m) => sh(ctr(m), `cat ${BATCHES} 2>/dev/null`).out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const config = (m) => JSON.parse(readFile(ctr(m), `${CONFIG}/config.json`));
    const ON = { DO_NOT_TRACK: '' };
    const sendable = (m) => shOk(ctr(m), `node -e 'const fs=require("fs"),f=process.argv[1],s=JSON.parse(fs.readFileSync(f));delete s.sentDay;fs.writeFileSync(f,JSON.stringify(s))' ${CONFIG}/analytics.json`);
    const timed = (m, env, ...args) => {
        const start = Date.now();
        const res = ccEnv(m, env, ...args);
        return { ...res, ms: Date.now() - start };
    };
    for (const m of MACHINES) {
        eq(S, `${m}: nothing sent under DO_NOT_TRACK, which turned it off in the config`, [received(m).length, config(m).analytics], [0, false]);
    }
    const place = { 'ssh-a': ['ssh', 'none'], 'ssh-b': ['folder', 'other'], 'dir-a': ['folder', 'dropbox'], 'dir-b': ['folder', 'dropbox'] };
    const DAILY = ['mode', 'sync_service', 'machines', 'accounts', 'claude_folders', 'plans', 'schedule', 'hook', 'lang', 'commands'];
    for (const m of MACHINES) {
        // saved, but still off while DO_NOT_TRACK is set
        eq(S, `${m}: config set analytics true`, cc(m, 'config', 'set', 'analytics', 'true').out,
            `analytics = true\n${fill(en.analytics.stillOff, { reason: en.analytics.why.dnt })}\n`);
        r = ccEnv(m, ON, 'setup', '--yes', '--offline', '--no-color');
        check(S, `${m}: setup says what is sent`, r.code === 0 && r.err.includes(en.analytics.notice), r.err);
        eq(S, `${m}: nothing sent offline`, received(m).length, 0);
        r = timed(m, ON, 'status');
        const [b, ...more] = received(m).map((x) => x.body);
        check(S, `${m}: status sends one batch, then exits`, r.code === 0 && b && !more.length && r.ms < 4000, `${r.ms} ms, ${received(m).length} batches; ${r.err}`);
        eq(S, `${m}: the batch's fields`, [Object.keys(b ?? {}).sort(), b?.app, b?.events.map((e) => e.name)],
            [['app', 'context', 'events', 'install_id', 'machine_id', 'sent_at'], 'cc-cost', ['cc_cost_setup', 'cc_cost_daily']]);
        const [setupEvent, daily] = b?.events ?? [];
        eq(S, `${m}: cc_cost_setup with its mode`, setupEvent?.props, { mode: place[m][0], sync_service: place[m][1], schedule: false, hook: true });
        eq(S, `${m}: cc_cost_daily's properties`, [Object.keys(daily?.props ?? {}), daily?.props.mode, daily?.props.sync_service], [DAILY, ...place[m]]);
        eq(S, `${m}: the commands by name`, daily?.props.commands, { setup: 1 });
        check(S, `${m}: machines counted`, Number.isInteger(daily?.props.machines) && daily.props.machines > 0, JSON.stringify(daily?.props));
        // nothing of the data: no name, path, id of the archive, cost or token count
        const strings = [], numbers = [];
        JSON.parse(JSON.stringify(b ?? {}), (k, v) => (strings.push(k), typeof v === 'string' ? strings.push(v) : typeof v === 'number' && numbers.push(v), v));
        // the login's own ids, not a prefix of them: a random id may hold "e2e-" in its hex; none of these can be in one
        const logins = Object.values(LOGIN).flatMap((l) => [l.accountUuid, l.organizationUuid]);
        const names = ['ssh-a', 'ssh-b', 'dir-a', 'dir-b', 'old-laptop', 'old-desktop', 'Personal', 'Work', ...logins, '/home', '/work', 'Dropbox', 'cc-cost-e2e', ID.P, ID.W, config(m).machineId];
        const leaks = strings.filter((x) => names.some((n) => x.includes(n)) || ['api', 'web'].includes(x));
        eq(S, `${m}: no name, path or id of the archive`, leaks, []);
        const report = [];
        JSON.parse(ccEnv(m, ON, 'daily', '--json', '--offline', '--no-sync').out, (k, v) => (typeof v === 'number' && !(Number.isInteger(v) && v < 100) && report.push(v), v));
        eq(S, `${m}: no cost or token count`, numbers.filter((n) => report.includes(n)), []);
        ccEnv(m, ON, 'status');
        eq(S, `${m}: one request a day`, received(m).length, 1);

        // the hook's sync, by the exact command setup wrote, never sends; the scheduled one does
        ccEnv(m, ON, 'setup', '--yes', '--offline', '--no-color', '--no-hook');
        sendable(m);
        const hookCmd = JSON.parse(readFile(ctr(m), `${CLAUDE}/settings.json`)).hooks.SessionEnd[0].hooks[0].command;
        check(S, `${m}: the hook runs sync --quiet --from-hook`, hookCmd.endsWith(' sync --quiet --from-hook'), hookCmd);
        r = sh(ctr(m), hookCmd, { env: ON, input: JSON.stringify({ hook_event_name: 'SessionEnd', session_id: 'x', reason: 'exit' }) });
        eq(S, `${m}: the hook's sync sends nothing`, [r.code, r.out, r.err, received(m).length], [0, '', '', 1]);
        r = ccEnv(m, ON, 'sync', '--quiet');
        const last = received(m).at(-1).body.events;
        eq(S, `${m}: the scheduled sync sends the second setup's event`, [r.code, received(m).length, last.map((e) => [e.name, e.props.mode])], [0, 2, [['cc_cost_setup', place[m][0]]]]);
        eq(S, `${m}: one cc_cost_daily today`, received(m).flatMap((x) => x.body.events).filter((e) => e.name === 'cc_cost_daily').length, 1);
    }

    // a Worker that does not answer: the run ends within the 3 s, and the events stay
    ccEnv('dir-b', ON, 'setup', '--yes', '--offline', '--no-color', '--no-hook');
    sendable('dir-b');
    shOk(ctr('dir-b'), `touch ${BATCHES}.hang`);
    r = timed('dir-b', ON, 'status');
    shOk(ctr('dir-b'), `rm ${BATCHES}.hang`);
    const waiting = JSON.parse(readFile(ctr('dir-b'), `${CONFIG}/analytics.json`)).queue;
    check(S, 'dir-b: no answer: the run ends within ~4 s, the event kept', r.code === 0 && r.ms < 4500 && received('dir-b').length === 3 && waiting.length === 1, `${r.ms} ms, ${waiting.length} kept`);
    // DO_NOT_TRACK as the containers have it: saved off again, said, nothing sent, the ids gone
    r = cc('dir-b', 'status');
    eq(S, 'dir-b: DO_NOT_TRACK turns it off again', [r.err.includes(en.analytics.dnt), config('dir-b').analytics, received('dir-b').length,
        sh(ctr('dir-b'), `test -e ${CONFIG}/analytics.json`).code], [true, false, 3, 1]);
    // CI: nothing recorded or sent, the config left as it is
    ccEnv('ssh-b', ON, 'setup', '--yes', '--offline', '--no-color', '--no-hook');
    sendable('ssh-b');
    r = ccEnv('ssh-b', { ...ON, CI: 'true' }, 'status');
    eq(S, 'ssh-b: nothing with CI set', [r.code, received('ssh-b').length, config('ssh-b').analytics, sh(ctr('ssh-b'), `test -e ${CONFIG}/analytics.json`).code], [0, 2, true, 1]);

    // ---------- 8. remove
    S = '8 remove';
    for (const m of MACHINES) {
        r = cc(m, 'setup', '--remove', '--offline', '--no-color');
        check(S, `${m}: setup --remove exits 0 and removes the hook`, r.code === 0 && r.out.includes(fill(en.setup.removed, { what: `${CLAUDE}/settings.json` })), r.out + r.err);
        eq(S, `${m}: the Claude settings keep only their own keys`, JSON.parse(readFile(ctr(m), `${CLAUDE}/settings.json`)), { cleanupPeriodDays: WINDOW });
    }
}

try {
    await main();
} catch (e) {
    failed++;
    console.log(`FAIL the run stopped: ${e.stack ?? e}`);
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
