// Preloaded with --import by every test script in package.json: the run gets a home, config folder, Claude folder
// and data folder of its own in a fresh temp folder, removed at exit, so no test, and no process a test starts,
// can read or write the real ones; and the network reaches only this computer.
// - A child process inherits this environment. One started with an `env` of its own gets the isolated value of every
//   key below that its env does not set to a value, however the call is written (child_process is patched at run
//   time). A key given as undefined keeps the isolated value: a test cannot unset one, only give its own.
// - fetch, http and https refuse any host but this computer's, redirects included; DO_NOT_TRACK keeps a spawned cc-cost,
//   which does not get this preload, from even trying to send statistics.
// Known limits: a child does not get this preload (a spawned cc-cost runs with --offline); worker_threads, net, tls,
// http2, dgram, WebSocket, dns and `new http.ClientRequest` are not patched. No test uses them; a test that needs one
// must isolate it itself.
import { createRequire, syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import util from 'node:util';

const require = createRequire(import.meta.url);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-cost-isolated-'));
const home = path.join(root, 'home');
fs.mkdirSync(home);
const env = process.env;

// Playwright looks for its browsers under the home folder; they are only read. The image for the Docker run sets this.
if (!env.PLAYWRIGHT_BROWSERS_PATH) {
    const real = os.homedir();
    env.PLAYWRIGHT_BROWSERS_PATH =
        process.platform === 'win32' ? path.join(env.LOCALAPPDATA || path.join(real, 'AppData', 'Local'), 'ms-playwright')
        : process.platform === 'darwin' ? path.join(real, 'Library', 'Caches', 'ms-playwright')
        : path.join(env.XDG_CACHE_HOME || path.join(real, '.cache'), 'ms-playwright');
}

const ISOLATED = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    CC_COST_DIR: path.join(root, 'data'),
    CC_COST_TASK: 'cc-cost-test', // never the real scheduled task or systemd units
    DO_NOT_TRACK: '1', // no anonymous statistics from any run a test starts; analytics tests give their own
    // the sync-folder detection reads these on Windows: never a real OneDrive
    OneDrive: '',
    OneDriveConsumer: '',
    OneDriveCommercial: '',
};
Object.assign(env, ISOLATED, { CC_COST_TEST_ROOT: root });
if (os.homedir() !== home) throw new Error(`test/isolate.mjs: os.homedir() is ${os.homedir()}, not the isolated ${home}`);

// ---------- child processes: an env of the call's own is completed with the isolated keys it leaves out

const cp = require('node:child_process');
const given = (env) => Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined));
const completed = (args) =>
    args.map((a, i) => (i > 0 && a && typeof a === 'object' && !Array.isArray(a) && a.env ? { ...a, env: { ...ISOLATED, ...given(a.env) } } : a));
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
    const real = cp[name];
    const patched = function (...args) {
        return real.apply(this, completed(args));
    };
    // exec and execFile promisify to { stdout, stderr } through their own custom function
    const custom = real[util.promisify.custom];
    if (custom) patched[util.promisify.custom] = (...args) => custom(...completed(args));
    cp[name] = patched;
}

// ---------- network: this computer only

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const refused = (where) => new Error(`network disabled in tests: ${where}`);
const isLocal = (url) => LOCAL.has(new URL(url).hostname);

// A redirect is not followed unless asked for; when it is, each hop must stay on this computer
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
    let url = input instanceof Request ? input.url : String(input);
    if (!isLocal(url)) throw refused(url);
    const manual = { ...init, redirect: 'manual' };
    if (init?.redirect !== 'follow') return realFetch(input, init?.redirect ? init : manual);
    let res = await realFetch(input, manual);
    for (let hops = 0; res.status >= 300 && res.status < 400 && res.headers.has('location'); hops++) {
        if (hops === 20) throw new TypeError('fetch failed: too many redirects');
        url = new URL(res.headers.get('location'), url).href;
        if (!isLocal(url)) throw refused(url);
        res = await realFetch(url, manual);
    }
    return res;
};

// http.request/get(url or options[, options][, callback]): the host the request would go to
function hostOf(args) {
    let host = 'localhost';
    for (const a of args.slice(0, 2)) {
        if (typeof a === 'string' || a instanceof URL) host = new URL(a).hostname;
        else if (a && typeof a === 'object') host = a.hostname ?? a.host ?? host;
    }
    return host;
}
for (const mod of [require('node:http'), require('node:https')])
    for (const name of ['request', 'get']) {
        const real = mod[name];
        mod[name] = function (...args) {
            const host = hostOf(args);
            if (!LOCAL.has(host)) throw refused(host);
            return real.apply(this, args);
        };
    }
// ---------- assert: a failure never walks a whole object graph
// To print a failed equality, node:assert inspects both values with depth 1000 and getters on, whatever
// util.inspect.defaultOptions say (internal/assert/assertion_error.js; on Node 25 even when the call gives a message).
// Given a happy-dom element, that walk runs the element's getters through the window and document. Its memory is not
// V8 heap, so --max-old-space-size does not stop it: one failed assert.equal(element, null) took 245 GB. Values other
// than plain data (primitives, arrays, plain objects) are therefore compared here, with the same comparison, and a
// failure names each one in a single bounded line.

const assert = require('node:assert');
const strict = require('node:assert/strict');
const plain = (v, depth = 0) =>
    v === null || (typeof v !== 'object' && typeof v !== 'function') ||
    (depth < 32 && (Array.isArray(v) || [Object.prototype, null].includes(Object.getPrototypeOf(v))) &&
        Object.values(v).every((x) => plain(x, depth + 1)));
// an object other than plain data by its class alone ([HTMLParagraphElement]); arrays and plain objects one level deep
const brief = (v) => util.inspect(v, {
    depth: v && typeof v === 'object' && !Array.isArray(v) && ![Object.prototype, null].includes(Object.getPrototypeOf(v)) ? -1 : 0,
    getters: false, customInspect: false, maxArrayLength: 10, maxStringLength: 100, breakLength: Infinity,
}).slice(0, 200);
for (const [names, same, wanted] of /** @type {const} */ ([
    [['equal', 'strictEqual'], Object.is, true],
    [['notEqual', 'notStrictEqual'], Object.is, false],
    [['deepEqual', 'deepStrictEqual'], util.isDeepStrictEqual, true],
    [['notDeepEqual', 'notDeepStrictEqual'], util.isDeepStrictEqual, false],
]))
    for (const name of names) {
        const real = strict[name];
        const bounded = function (actual, expected, message) {
            if (plain(actual) && plain(expected)) return real.apply(this, arguments);
            if (same(actual, expected) === wanted) return;
            if (message instanceof Error) throw message;
            throw new assert.AssertionError({
                message: message ?? `${name} failed: ${brief(actual)} ${wanted ? 'is not' : 'is'} ${brief(expected)}`,
                actual: brief(actual), expected: brief(expected), operator: 'fail', stackStartFn: bounded,
            });
        };
        strict[name] = bounded;
        // the legacy module's strict functions are the same ones; its loose equal and deepEqual stay as they are
        if (name.includes('Strict')) assert[name] = bounded;
    }

syncBuiltinESMExports(); // `import { spawn } from 'node:child_process'` and the like see the patches

// ---------- the temp folder goes with the process

const cleanup = () => fs.rmSync(root, { recursive: true, force: true });
process.on('exit', cleanup);
for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM']))
    process.on(signal, () => {
        cleanup();
        process.exit(128 + os.constants.signals[signal]);
    });
