import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { LANGS } from '../src/i18n/index.ts';
import { tempDir } from './tmp.ts';

// What `yarn build` leaves in dist/. Run by `yarn test:build`, which builds first; not part of `yarn test`, which needs no build.

const root = path.join(import.meta.dirname, '..');
const dist = (...p: string[]) => path.join(root, 'dist', ...p);
const { name, version, bin, repository, author, homepage } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as
    { name: string; version: string; bin: unknown; repository: { url: string }; author: { name: string; url: string }; homepage: string };
const BIN = { 'cc-cost': 'dist/cli.js' };

// yarn install rewrites bin in the working copy as a string, which npm reads as the package name without its scope;
// the committed package.json keeps the object form.
test('bin is the command cc-cost running dist/cli.js; the committed package.json keeps the object form', (t) => {
    assert.deepEqual(typeof bin === 'string' ? { [name.replace(/^@[^/]+\//, '')]: bin } : bin, BIN);
    const r = spawnSync('git', ['show', 'HEAD:package.json'], { cwd: root, encoding: 'utf8' });
    if (r.status !== 0) return t.skip(`no committed package.json to read: ${r.error?.message ?? r.stderr.trim()}`);
    assert.deepEqual((JSON.parse(r.stdout) as { bin: unknown }).bin, BIN);
});

// An interrupted build leaves its temporary file in dist/ (the next build keeps any .tmp, which may be a concurrent build's).
test('the package holds only the built files, never a build\'s leftover temporary file', () => {
    const stray = dist('.0-cli.js.tmp');
    fs.writeFileSync(stray, '');
    try {
        const r = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' });
        assert.equal(r.status, 0, r.stderr);
        const files = (JSON.parse(r.stdout) as { files: { path: string }[] }[])[0]!.files.map((f) => f.path);
        assert.equal(files.some((f) => f.endsWith('.tmp')), false);
        assert.ok(files.includes('dist/cli.js') && files.includes('dist/dashboard.html'));
    } finally {
        fs.rmSync(stray, { force: true });
    }
});

test('dist/cli.js is the 3.0 CLI, runnable on its own, with the package version bundled in', () => {
    assert.ok(fs.readFileSync(dist('cli.js'), 'utf8').startsWith('#!/usr/bin/env node\n'));
    // A copy far from package.json and node_modules: nothing is looked up beside it
    const alone = path.join(tempDir('cc-cost-build-'), 'cli.js');
    fs.copyFileSync(dist('cli.js'), alone);
    const r = spawnSync(process.execPath, [alone, '--version', '--offline'], { encoding: 'utf8' });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, version + '\n', '']);
});

test('dist/dashboard.html names its version and loads only its own hashed files, with no inline script; its only network URLs are package.json\'s links', () => {
    const html = fs.readFileSync(dist('dashboard.html'), 'utf8');
    assert.ok(html.includes(`<meta name="cc-cost-version" content="${version}">`));
    assert.ok(html.includes('<meta name="cc-cost-page" content="3">'));
    // the links, as anchors only: followed when clicked, never loaded
    const anchors = [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(anchors, [
        ['https://github.com/ugurcandede/cc-cost', 'GitHub'], [`https://www.npmjs.com/package/${name}`, 'npm'], [homepage, 'cc-cost'], [author.url, author.name],
        ['https://github.com/ugurcandede', '@ugurcandede'],
    ]);
    assert.equal(repository.url, 'git+https://github.com/ugurcandede/cc-cost.git');
    const rest = html.replace(/<a [^>]*href="[^"]*"/g, '<a');
    assert.ok(!/https?:/.test(rest), 'no other network URL, the favicon\'s xmlns included: it is URL-encoded');
    // the logo as the tab's icon, in the page itself
    const icon = /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,([^"]*)">/.exec(html);
    assert.equal(decodeURIComponent(icon![1]!), fs.readFileSync(path.join(root, 'docs', 'assets', 'logo.svg'), 'utf8').trim());
    // and as a PNG, which Safari shows, before the SVG; the same PNG for the home screen
    const pngs = [...html.matchAll(/<link rel="(icon" type="image\/png" sizes="180x180|apple-touch-icon)" href="data:image\/png;base64,([^"]*)">/g)];
    assert.deepEqual(pngs.map((m) => m[1]), ['icon" type="image/png" sizes="180x180', 'apple-touch-icon']);
    assert.ok(html.indexOf('image/png') < html.indexOf('image/svg+xml') && html.indexOf('image/svg+xml') < html.indexOf('apple-touch-icon'), 'PNG, SVG, then the touch icon');
    for (const m of pngs) {
        const bytes = Buffer.from(m[2]!, 'base64');
        assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'a PNG');
        assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [180, 180]);
        assert.deepEqual(bytes, fs.readFileSync(path.join(root, 'src', 'dashboard', 'favicon-180.png')));
    }

    const refs = [...rest.matchAll(/(?:href|src)="(?!data:)([^"]*)"/g)].map((m) => m[1]!);
    assert.deepEqual(refs.map((r) => r.replace(/-[A-Z0-9]{8}\./, '-#.')), ['dashboard/style-#.css', 'dashboard/app-#.js']);
    assert.deepEqual(fs.readdirSync(dist('dashboard')).sort(), refs.map((r) => path.basename(r)).sort());

    const scripts = [...html.matchAll(/<script([^>]*)>([^]*?)<\/script>/g)];
    assert.equal(scripts.length, 1);
    for (const [, attrs, body] of scripts) assert.deepEqual([/\ssrc=/.test(attrs!), body], [true, '']);

    const css = fs.readFileSync(dist(refs[0]!), 'utf8');
    const urls = [...css.matchAll(/url\(([^)]*)\)/g)].map((m) => m[1]!);
    assert.equal(urls.length, 14, 'the 14 font files');
    for (const url of urls) assert.ok(url.startsWith('data:font/woff2;base64,'), url.slice(0, 40));
    // the script: no network address but the XML namespaces Preact names its SVG and MathML elements by
    const js = fs.readFileSync(dist(refs[1]!), 'utf8');
    assert.deepEqual([...new Set(js.match(/https?:\/\/[^"'`\s)]*/g))].sort(), ['http://www.w3.org/1998/Math/MathML', 'http://www.w3.org/1999/xhtml', 'http://www.w3.org/2000/svg']);
});

test('dist/dashboard.html says what to do before its script runs, in every language, from src/i18n', () => {
    const html = fs.readFileSync(dist('dashboard.html'), 'utf8');
    assert.ok(!html.includes('{{fallback}}'));
    for (const [lang, t] of Object.entries(LANGS)) {
        const [before, after] = t.dash.fallback.split('{cmd}');
        assert.ok(html.includes(`<p lang="${lang}">${before}<code>cc-cost report --serve</code>${after}</p>`), lang);
    }
});

// From the sources (yarn dev) the page is the one in dist/ as well
for (const cli of [dist('cli.js'), path.join(root, 'src', 'cli', 'bin.ts')]) {
    test(`${path.relative(root, cli)} writes the built page into the data folder; report --no-open names it`, () => {
        const data = tempDir('cc-cost-build-data-');
        const r = spawnSync(process.execPath, [cli, 'report', '--no-sync', '--no-open', '--offline'], {
            encoding: 'utf8', env: { ...process.env, CC_COST_DIR: data, CI: '1' }, // CI: no statistics, nor DO_NOT_TRACK's line
        });
        assert.deepEqual([r.status, r.stdout, r.stderr], [0, `dashboard: ${path.join(data, 'dashboard.html')}\n`, '']);
        const built = ['dashboard.html', ...fs.readdirSync(dist('dashboard')).map((f) => path.join('dashboard', f))];
        for (const f of built) assert.equal(fs.readFileSync(path.join(data, f), 'utf8'), fs.readFileSync(dist(f), 'utf8'), f);
    });
}

// The real opener, absent: PATH is an empty folder, so no opener can start. Not on Windows, which finds rundll32 anyway.
test('report with no opener on PATH: the path printed, exit 0, nothing left waiting', { skip: process.platform === 'win32' && 'Windows finds rundll32 without PATH' }, () => {
    const data = tempDir('cc-cost-build-data-');
    const empty = tempDir('cc-cost-build-path-');
    const r = spawnSync(process.execPath, [dist('cli.js'), 'report', '--no-sync', '--offline'], {
        encoding: 'utf8', cwd: empty, timeout: 20_000, env: { ...process.env, CC_COST_DIR: data, PATH: empty, CI: '1' },
    });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, `dashboard: ${path.join(data, 'dashboard.html')}\n`, '']);
});
