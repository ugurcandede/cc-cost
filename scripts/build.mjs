// The one build (yarn build): the CLI into dist/cli.js, the page into dist/dashboard.html and dist/dashboard/.
// Each file is written whole under a temporary name in dist/ and renamed over the old one, and only files this build did
// not make are removed, last: a run reading dist/ meanwhile (a test of another script, which builds first too) never
// finds it missing or half-written. --page builds only the page (yarn dev). Asset names carry a content hash, so two versions' pages never mix.
// CC_COST_VERSION, when set, is the version written into the page instead of package.json's: only scripts/demo sets
// it, so the screenshots show the version about to be released.
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
// TypeScript, imported as it is: Node ≥ 22.18 strips its types, as yarn dev relies on
import { LANGS, fill } from '../src/i18n/index.ts';

const root = path.join(import.meta.dirname, '..');
const src = path.join(root, 'src');
const dist = path.join(root, 'dist');
const pageOnly = process.argv.includes('--page');
const put = (file, data, mode) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = path.join(dist, `.${process.pid}-${path.basename(file)}.tmp`);
    fs.writeFileSync(tmp, data, { mode });
    fs.renameSync(tmp, file);
};
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = process.env.CC_COST_VERSION || pkg.version;
// The tab's icon: the logo, URL-encoded into the page (so its xmlns is no network address in it)
const favicon = 'data:image/svg+xml,' + encodeURIComponent(fs.readFileSync(path.join(root, 'docs', 'assets', 'logo.svg'), 'utf8').trim());
// and as a 180×180 PNG, for Safari, which shows no SVG icon, and for the home screen
const png = 'data:image/png;base64,' + fs.readFileSync(path.join(src, 'dashboard', 'favicon-180.png')).toString('base64');
// The page's links, from package.json: the only network addresses in it, and only as links
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const repo = pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, '');
const about = {
    repo,
    npm: `https://www.npmjs.com/package/${pkg.name}`,
    home: pkg.homepage,
    author: pkg.author.url,
    name: pkg.author.name,
    profile: repo.replace(/\/[^/]+$/, ''), // the repository's owner, on the same site
    owner: repo.split('/').at(-2),
};
// What the page says before its script runs, or when it cannot: a line in every language
const fallback = Object.entries(LANGS)
    .map(([lang, t]) => `<p lang="${lang}">${fill(esc(t.dash.fallback), { cmd: '<code>cc-cost report --serve</code>' })}</p>`)
    .join('\n');

if (!pageOnly) {
    const { outputFiles } = await esbuild.build({
        entryPoints: [path.join(src, 'cli', 'bin.ts')],
        outfile: path.join(dist, 'cli.js'),
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
        logLevel: 'warning',
        write: false,
    });
    put(outputFiles[0].path, outputFiles[0].contents, 0o755);
}

// A classic script, not a module: modules do not load from file://. The fonts become data: URLs in the CSS.
const out = path.join(dist, 'dashboard');
const { metafile, outputFiles } = await esbuild.build({
    entryPoints: { app: path.join(src, 'dashboard', 'entry.ts'), style: path.join(src, 'dashboard', 'style.css') },
    outdir: out,
    entryNames: '[name]-[hash]',
    bundle: true,
    minify: true,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    loader: { '.woff2': 'dataurl' },
    metafile: true,
    logLevel: 'warning',
    write: false,
});
for (const f of outputFiles) put(f.path, f.contents);
const built = Object.keys(metafile.outputs).map((f) => path.basename(f));
const name = (ext) => built.find((f) => f.endsWith(ext));
const html = fs.readFileSync(path.join(src, 'dashboard', 'index.html'), 'utf8')
    .replace('{{version}}', version)
    .replace('{{icon}}', favicon)
    .replaceAll('{{png}}', png)
    .replace('{{fallback}}', () => fallback)
    .replace(/\{\{(repo|npm|home|author|name|profile|owner)\}\}/g, (_, k) => esc(about[k]))
    .replace('{{style}}', name('.css'))
    .replace('{{app}}', name('.js'));
put(path.join(dist, 'dashboard.html'), html);

// What an earlier build left that this one did not make: an older page's assets, anything else in dist/
for (const f of fs.readdirSync(out)) if (!built.includes(f)) fs.rmSync(path.join(out, f), { force: true });
for (const f of fs.readdirSync(dist))
    if (!['cli.js', 'dashboard', 'dashboard.html'].includes(f) && !f.endsWith('.tmp')) fs.rmSync(path.join(dist, f), { recursive: true, force: true });
