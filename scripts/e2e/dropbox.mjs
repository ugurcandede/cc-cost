// A sync service like Dropbox, between two machines' copies of one shared folder (each a Docker volume):
//   node dropbox.mjs <delay ms> <state file> <dir>=<machine> <dir>=<machine>
// A change on one side (a file written, replaced or deleted) reaches the other side once it is <delay> old, written
// there under a temporary name and renamed into place. A file both sides changed differently within that time is kept
// as the first side wrote it, and the second side's version is kept beside it on both sides as Dropbox names it:
// "index (dir-b's conflicted copy 2026-12-20).cc-cost". Files whose name ends in .tmp are a writer's work in progress
// and are never copied. The state file says whether everything is in sync, for the runner to wait on.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [delayArg, stateFile, ...sides] = process.argv.slice(2);
const delay = Number(delayArg);
const [A, B] = sides.map((s) => {
    const [dir, machine] = s.split('=');
    return { dir, machine };
});

const hash = (file) => createHash('sha1').update(fs.readFileSync(file)).digest('hex');

// relative path -> content hash, of every file but work in progress
function list(root) {
    const out = new Map();
    const walk = (dir) => {
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return; // removed meanwhile
        }
        for (const e of entries) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) walk(p);
            else if (e.isFile() && !e.name.endsWith('.tmp')) {
                try {
                    out.set(path.relative(root, p), hash(p));
                } catch {
                    // removed meanwhile: seen on the next round
                }
            }
        }
    };
    walk(root);
    return out;
}

function put(side, rel, from) {
    const file = path.join(side.dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.dropbox.tmp`;
    fs.copyFileSync(from, tmp);
    fs.renameSync(tmp, file);
}

function remove(side, rel) {
    fs.rmSync(path.join(side.dir, rel), { force: true });
    // folders left empty go too, as the other side removed them
    for (let d = path.dirname(rel); d !== '.'; d = path.dirname(d)) {
        try {
            fs.rmdirSync(path.join(side.dir, d));
        } catch {
            break;
        }
    }
}

const conflictName = (rel, machine) => {
    const ext = path.extname(rel);
    const date = new Date().toISOString().slice(0, 10);
    return `${rel.slice(0, rel.length - ext.length)} (${machine}'s conflicted copy ${date})${ext}`;
};

const base = list(A.dir); // the seeded folders start the same
const pending = new Map(); // path -> when a change was first seen
let synced = 0;

function round() {
    const a = list(A.dir);
    const b = list(B.dir);
    const now = Date.now();
    let changes = 0;
    for (const rel of new Set([...a.keys(), ...b.keys(), ...base.keys()])) {
        const ha = a.get(rel), hb = b.get(rel), o = base.get(rel);
        if (ha === o && hb === o) {
            pending.delete(rel);
            continue;
        }
        changes++;
        if (!pending.has(rel)) pending.set(rel, now);
        if (now - pending.get(rel) < delay) continue;
        pending.delete(rel);
        try {
            if (ha === hb) {
                // the same change on both sides
            } else if (hb === o) {
                if (ha === undefined) remove(B, rel);
                else put(B, rel, path.join(A.dir, rel));
                console.log(`${A.machine} -> ${B.machine}: ${ha === undefined ? 'removed ' : ''}${rel}`);
            } else if (ha === o) {
                if (hb === undefined) remove(A, rel);
                else put(A, rel, path.join(B.dir, rel));
                console.log(`${B.machine} -> ${A.machine}: ${hb === undefined ? 'removed ' : ''}${rel}`);
            } else if (ha === undefined || hb === undefined) {
                // removed on one side, changed on the other: the change wins
                const [have, lack] = ha === undefined ? [B, A] : [A, B];
                put(lack, rel, path.join(have.dir, rel));
                console.log(`${have.machine} -> ${lack.machine}: ${rel} (kept over a removal)`);
            } else {
                const copy = conflictName(rel, B.machine);
                put(A, copy, path.join(B.dir, rel));
                put(B, copy, path.join(B.dir, rel));
                put(B, rel, path.join(A.dir, rel));
                base.set(copy, hb);
                console.log(`conflict: ${rel}; ${B.machine}'s version kept as ${copy}`);
            }
        } catch (e) {
            // a writer replaced the file meanwhile: the next round sees it again
            console.log(`retry ${rel}: ${e.message}`);
            continue;
        }
        const now2 = list(A.dir).get(rel);
        if (now2 === undefined) base.delete(rel);
        else base.set(rel, now2);
    }
    if (!changes) synced++;
    else synced = 0;
    fs.writeFileSync(stateFile + '.tmp', JSON.stringify({ idle: synced, pending: pending.size }));
    fs.renameSync(stateFile + '.tmp', stateFile);
}

console.log(`syncing ${A.dir} (${A.machine}) and ${B.dir} (${B.machine}), ${delay} ms behind`);
setInterval(round, 250);
