import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { BUNDLED, chooseTable, modelId, normModel, parsePricingPage, priceFor, PRICING_URL, sourceName, storedTable, tiersFor, tierThresholds, withFallback } from '../../src/core/pricing.ts';
import { LANGS } from '../../src/i18n/index.ts';
import type { PriceTable } from '../../src/core/pricing.ts';

// Trimmed copy of the structure of https://platform.claude.com/docs/en/about-claude/pricing.md
const PAGE = `
## Model pricing

| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Claude Fable 5.1 | $10 / MTok | $12.50 / MTok | $20 / MTok | $0.25 / MTok<sup>1</sup> | $50 / MTok |
| Claude Mythos 5.1 ([limited availability](https://anthropic.com/glasswing)) | $10 / MTok | $12.50 / MTok | $20 / MTok | $0.25 / MTok<sup>1</sup> | $50 / MTok |
| Claude Opus 5 | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok |
| Claude Opus 4.8 | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok |
| Claude Sonnet 5 | $2 / MTok | $2.50 / MTok | $4 / MTok | $0.20 / MTok | $10 / MTok |
| Claude Haiku 3.5 ([retired, except on Bedrock and Google Cloud](https://x)) | $0.80 / MTok | $1 / MTok | $1.60 / MTok | $0.08 / MTok | $4 / MTok |

## Cloud platform pricing

| Model | Batch input | Batch output |
| Claude Opus 5 | $2.50 / MTok | $12.50 / MTok |

### Fast mode pricing

| Model | Input | Output |
| ------------------------------- | ---------- | ---------- |
| Claude Opus 5 / Claude Opus 4.8 | $10 / MTok | $50 / MTok |

Web search is available on the Claude API for **$10 per 1,000 searches**, plus standard token costs.
`;

const fixture = fs.readFileSync(new URL('../fixtures/pricing-2026-12-19.md', import.meta.url), 'utf8');
const parsed = () => { const r = parsePricingPage(fixture, '2026-12-19T00:00:00Z'); assert.ok(r.ok); return r.table; };

// A model table of five ordinary models (Claude Opus 5 is left to the rows under test), then the rows under
// test, then whatever follows the table.
const page = (rows: string, rest = '') => `
## Model pricing

| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Claude Opus 4.8 | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok |
| Claude Sonnet 4.6 | $3 / MTok | $3.75 / MTok | $6 / MTok | $0.30 / MTok | $15 / MTok |
| Claude Sonnet 5 | $2 / MTok | $2.50 / MTok | $4 / MTok | $0.20 / MTok | $10 / MTok |
| Claude Haiku 4.5 | $1 / MTok | $1.25 / MTok | $2 / MTok | $0.10 / MTok | $5 / MTok |
| Claude Fable 5.1 | $10 / MTok | $12.50 / MTok | $20 / MTok | $0.25 / MTok | $50 / MTok |
${rows}

${rest}`;
// the same, with a fast mode table of the given rows
const pageWithFast = (modelRows: string[], fastRows: string[]) =>
    page(modelRows.join('\n'), `### Fast mode pricing\n\n| Model | Input | Output |\n| ----- | ----- | ----- |\n${fastRows.join('\n')}\n`);
const UP = '| Claude Haiku 5.5 (for prompts up to 100,000 tokens) | $0.10 / MTok | $0.125 / MTok | $0.20 / MTok | $0.01 / MTok | $0.50 / MTok |';
const OVER = '| Claude Haiku 5.5 (for prompts over 100,000 tokens) | $0.50 / MTok | $0.625 / MTok | $1 / MTok | $0.05 / MTok | $2.50 / MTok |';
const parse = (md: string) => { const r = parsePricingPage(md, 'x'); assert.ok(r.ok); return r.table; };

test('model ids lose their date and [1m] suffix', () => {
    assert.equal(normModel('claude-opus-4-5-20251101'), 'claude-opus-4-5');
    assert.equal(normModel('claude-opus-5[1m]'), 'claude-opus-5');
    assert.equal(normModel('claude-opus-5'), 'claude-opus-5');
});

test('model names map to ids', () => {
    assert.equal(modelId('Claude Opus 4.8'), 'claude-opus-4-8');
    assert.equal(modelId('Claude Opus 4'), 'claude-opus-4');
    assert.equal(modelId('Claude Fable 5.1'), 'claude-fable-5-1');
    assert.equal(modelId('Claude Haiku 3.5 ([retired](https://x))'), 'claude-3-5-haiku');
    assert.equal(modelId('Model'), undefined);
});

test('pricing page parses: base, fast with cache multipliers, web search', () => {
    const t = parse(PAGE);
    assert.deepEqual(t.models['claude-fable-5-1'], [10, 12.5, 20, 0.25, 50]);
    assert.deepEqual(t.models['claude-mythos-5-1'], [10, 12.5, 20, 0.25, 50]);
    assert.deepEqual(t.models['claude-3-5-haiku'], [0.8, 1, 1.6, 0.08, 4]);
    assert.deepEqual(t.fast['claude-opus-5'], [10, 12.5, 20, 1, 50]);
    assert.deepEqual(t.fast['claude-opus-4-8'], [10, 12.5, 20, 1, 50]);
    assert.equal(t.webSearch, 0.01);
    // the batch table under another heading must not leak into base prices
    assert.equal(t.models['claude-opus-5']![0], 5);
});

test('an unrecognizable page is rejected, not half-parsed', () => {
    assert.deepEqual(parsePricingPage('## Model pricing\n| Claude Opus 5 | $5 / MTok |', 'x'), { ok: false, reason: 'models' });
});

test('the live page of 2026-12-19 parses whole', () => {
    const t = parsed();
    assert.equal(Object.keys(t.models).length, 21);
    assert.deepEqual(t.models['claude-opus-5-5'], [4, 5, 8, 0.2, 20]);
    assert.deepEqual(t.fast['claude-opus-5-5'], [8, 10, 16, 0.4, 40]);
    assert.deepEqual(t.fast['claude-fable-5-2'], [16, 20, 32, 0.4, 80]);
    assert.deepEqual(t.fast['claude-opus-5'], [10, 12.5, 20, 1, 50]);
    assert.equal(t.webSearch, 0.01);
});

test('Haiku 5.5: the lower tier is the price, the upper is a tier above 100,000 tokens', () => {
    const t = parsed();
    assert.deepEqual(t.models['claude-haiku-5-5'], [0.1, 0.125, 0.2, 0.01, 0.5]);
    assert.deepEqual(t.tiers?.['claude-haiku-5-5'], [{ above: 100000, price: [0.5, 0.625, 1, 0.05, 2.5] }]);
});

test('the bundled table is the parsed page plus the models it dropped', () => {
    const t = parsed();
    for (const [m, p] of Object.entries(t.models)) assert.deepEqual(BUNDLED.models[m], p, m);
    for (const [m, p] of Object.entries(t.fast)) assert.deepEqual(BUNDLED.fast[m], p, m);
    assert.deepEqual(BUNDLED.tiers, t.tiers);
    assert.deepEqual(BUNDLED.models['claude-3-5-haiku'], [0.8, 1, 1.6, 0.08, 4]);
    assert.equal(BUNDLED.date, '2026-12-31');
});

test('the live page of 2026-12-31 parses whole: Opus 5.6 and Sonnet 5.6; the bundled table is it plus the models it dropped', () => {
    const page = fs.readFileSync(new URL('../fixtures/pricing-2026-12-31.md', import.meta.url), 'utf8');
    const r = parsePricingPage(page, '2026-12-31');
    assert.ok(r.ok);
    const t = r.table;
    assert.deepEqual(t.models['claude-opus-5-6'], [4, 5, 8, 0.2, 20]);
    assert.deepEqual(t.models['claude-sonnet-5-6'], [2, 2.5, 4, 0.1, 10]);
    assert.deepEqual(t.fast['claude-opus-5-6'], [8, 10, 16, 0.4, 40]);
    assert.deepEqual(BUNDLED.models, { ...t.models, 'claude-3-5-haiku': [0.8, 1, 1.6, 0.08, 4] });
    assert.deepEqual(BUNDLED.fast, { ...t.fast, 'claude-opus-4-8': [10, 12.5, 20, 1, 50] });
    assert.deepEqual(BUNDLED.tiers, t.tiers);
    assert.equal(BUNDLED.webSearch, t.webSearch);
});

test('tier rows in reverse order give the same price and tier', () => {
    const t = parse(page(`${OVER}\n${UP}`));
    assert.deepEqual(t.models['claude-haiku-5-5'], [0.1, 0.125, 0.2, 0.01, 0.5]);
    assert.deepEqual(t.tiers, { 'claude-haiku-5-5': [{ above: 100000, price: [0.5, 0.625, 1, 0.05, 2.5] }] });
});

test('an "over" row without its "up to" row is the price, with no tier', () => {
    const t = parse(page(OVER));
    assert.deepEqual(t.models['claude-haiku-5-5'], [0.5, 0.625, 1, 0.05, 2.5]);
    assert.equal(t.tiers?.['claude-haiku-5-5'], undefined);
});

test('cells with and without USD parse in one table', () => {
    const t = parse(page('| Claude Sonnet 5.5 | $2 USD / MTok | $2.50 / MTok | $4 USD / MTok | $0.10 / MTok | $10 USD/MTok |'));
    assert.deepEqual(t.models['claude-sonnet-5-5'], [2, 2.5, 4, 0.1, 10]);
});

test('a model row with a cell that is not a price is left out', () => {
    const t = parse(page('| Claude Opus 9 | soon | $2.50 / MTok | $4 / MTok | $0.10 / MTok | $10 / MTok |'));
    assert.equal(t.models['claude-opus-9'], undefined);
});

test('a fast mode heading whose table yields no model rejects the page', () => {
    assert.deepEqual(parsePricingPage(page('', '### Fast mode pricing\n\n| Model | Input | Output |\n| ----- | ----- | ----- |\n'), 'x'), { ok: false, reason: 'fast' });
});

test('a page without tier rows still says it has no tiers', () => {
    assert.deepEqual(parse(page('')).tiers, {});
});

test('no fast mode heading: no fast prices', () => {
    assert.deepEqual(parse(page('')).fast, {});
});

test('a fast row whose base model is not in the model table is skipped (Opus 4.8 is the valid row: page() lists no ordinary Opus 5)', () => {
    const fast = '### Fast mode pricing\n\n| Model | Input | Output |\n| ----- | ----- | ----- |\n'
        + '| Claude Opus 4.8 | $10 USD / MTok | $50 USD / MTok |\n| Claude Opus 9 | $10 / MTok | $50 / MTok |\n| Claude Sonnet 5 | $10 / MTok | $50 / MTok | later |\n';
    assert.deepEqual(parse(page('', fast)).fast, { 'claude-opus-4-8': [10, 12.5, 20, 1, 50] });
});

test('no web search line: the bundled search price', () => {
    assert.equal(parse(page('')).webSearch, BUNDLED.webSearch);
});

test('tiersFor: the list of a key without an override', () => {
    const t = parsed();
    assert.deepEqual(tiersFor(t, 'claude-haiku-5-5', false), [{ above: 100000, price: [0.5, 0.625, 1, 0.05, 2.5] }]);
    assert.deepEqual(tiersFor(t, 'claude-haiku-5-5', true), []);
    assert.deepEqual(tiersFor({ ...t, overrides: { 'claude-haiku-5-5': [1, 1, 1, 1, 1] } }, 'claude-haiku-5-5', false), []);
    assert.deepEqual(tiersFor(t, 'claude-opus-5', false), []);
    assert.deepEqual(tiersFor({ ...t, tiers: undefined }, 'claude-haiku-5-5', false), []);
    // an override priceFor ignores leaves the table price, and its tiers, in place
    assert.equal(tiersFor({ ...t, overrides: { 'claude-haiku-5-5': [1, 1, 1, 1] } }, 'claude-haiku-5-5', false).length, 1);
});

test('storedTable: nothing, only overrides, or a whole table with bundled gaps filled', () => {
    assert.deepEqual(storedTable(undefined), BUNDLED);
    assert.deepEqual(storedTable(null), BUNDLED);
    const own = { 'claude-opus-5': [1, 1, 1, 1, 1] };
    assert.deepEqual(storedTable({ overrides: own }), { ...BUNDLED, overrides: own });
    const live: PriceTable = {
        date: '2026-12-20', source: 'live', webSearch: 0.02,
        models: { 'claude-opus-5': [9, 9, 9, 9, 9] }, fast: {},
        tiers: { 'claude-opus-5': [{ above: 5, price: [8, 8, 8, 8, 8] }] },
    };
    const t = storedTable(live);
    assert.equal(t.source, 'live');
    assert.equal(t.webSearch, 0.02);
    assert.deepEqual(t.models, { ...BUNDLED.models, 'claude-opus-5': [9, 9, 9, 9, 9] });
    assert.deepEqual(t.fast, BUNDLED.fast);
    assert.deepEqual(t.tiers, { ...BUNDLED.tiers, 'claude-opus-5': [{ above: 5, price: [8, 8, 8, 8, 8] }] });
});

test('a bundled tier only for a model the table lacks', () => {
    const base = { date: 'x', source: 'live', fast: {}, webSearch: 0.01, tiers: {} };
    const listed = withFallback({ ...base, models: { 'claude-haiku-5-5': [1, 1, 1, 1, 1] } });
    assert.equal(listed.tiers?.['claude-haiku-5-5'], undefined);
    assert.deepEqual(tiersFor(listed, 'claude-haiku-5-5', false), []);
    const lacking = withFallback({ ...base, models: { 'claude-opus-5': [5, 6.25, 10, 0.5, 25] } });
    assert.deepEqual(lacking.tiers?.['claude-haiku-5-5'], BUNDLED.tiers!['claude-haiku-5-5']);
});

test('withFallback treats a missing fast or models map as empty', () => {
    const noFast = withFallback({ date: 'x', source: 'x', models: {}, webSearch: 0.01, tiers: {} } as PriceTable);
    assert.deepEqual(noFast.fast, BUNDLED.fast);
    const noModels = withFallback({ date: 'x', source: 'x', fast: {}, webSearch: 0.01, tiers: {} } as PriceTable);
    assert.deepEqual(noModels.models, BUNDLED.models);
    assert.deepEqual(noModels.tiers, BUNDLED.tiers);
});

test('a table from before tiers takes bundled prices and tiers for tiered models', () => {
    const t = storedTable({
        date: 'x', source: 'live', fast: {}, webSearch: 0.01,
        models: { 'claude-haiku-5-5': [0.5, 0.625, 1, 0.05, 2.5], 'claude-opus-5': [9, 9, 9, 9, 9] },
    });
    assert.deepEqual(t.models['claude-haiku-5-5'], [0.1, 0.125, 0.2, 0.01, 0.5]);
    assert.deepEqual(tiersFor(t, 'claude-haiku-5-5', false), [{ above: 100000, price: [0.5, 0.625, 1, 0.05, 2.5] }]);
    assert.deepEqual(t.models['claude-opus-5'], [9, 9, 9, 9, 9]);
});

test('overrides win; fast rows use fast prices', () => {
    assert.deepEqual(priceFor({ ...BUNDLED, overrides: { 'claude-opus-5': [1, 1, 1, 1, 1] } }, 'claude-opus-5', false), [1, 1, 1, 1, 1]);
    assert.equal(priceFor(BUNDLED, 'claude-opus-5', true)![4], 50);
    assert.deepEqual(priceFor({ ...BUNDLED, overrides: { 'claude-opus-5-fast': [2, 2, 2, 2, 2] } }, 'claude-opus-5', true), [2, 2, 2, 2, 2]);
    assert.equal(priceFor(BUNDLED, 'claude-opus-4-7', true), undefined);
});

test('an override of the wrong length is ignored', () => {
    assert.deepEqual(priceFor({ ...BUNDLED, overrides: { 'claude-opus-5': [1, 1, 1, 1] } }, 'claude-opus-5', false), BUNDLED.models['claude-opus-5']);
});

test('three tiers of one model, in any order, with K and M thresholds', () => {
    const t = parse(page([
        '| Claude Opus 5 (for prompts over 1M tokens) | $9 / MTok | $9 / MTok | $9 / MTok | $9 / MTok | $9 / MTok |',
        '| Claude Opus 5 (for prompts up to 200K tokens) | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok |',
        '| Claude Opus 5 (for prompts 200K to 1M tokens) | $7 / MTok | $7 / MTok | $7 / MTok | $7 / MTok | $7 / MTok |',
    ].join('\n')));
    assert.deepEqual(t.models['claude-opus-5'], [5, 6.25, 10, 0.5, 25]);
    assert.deepEqual(t.tiers['claude-opus-5'], [
        { above: 200000, price: [7, 7, 7, 7, 7] },
        { above: 1000000, price: [9, 9, 9, 9, 9] },
    ]);
});

test('fast mode tiers are keyed <model>-fast and scale cache prices from the same tier', () => {
    // a page where Opus 5 has a tier over 200K, and fast mode has its own two rows
    const t = parse(pageWithFast(
        ['| Claude Opus 5 (for prompts up to 200K tokens) | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok |',
         '| Claude Opus 5 (for prompts over 200K tokens) | $10 / MTok | $12.50 / MTok | $20 / MTok | $1 / MTok | $50 / MTok |'],
        ['| Claude Opus 5 (for prompts up to 200K tokens) | $10 / MTok | $50 / MTok |',
         '| Claude Opus 5 (for prompts over 200K tokens) | $20 / MTok | $100 / MTok |'],
    ));
    assert.deepEqual(t.fast['claude-opus-5'], [10, 12.5, 20, 1, 50]);
    assert.deepEqual(t.tiers['claude-opus-5-fast'], [{ above: 200000, price: [20, 25, 40, 2, 100] }]);
    assert.deepEqual(tiersFor(t, 'claude-opus-5', true), t.tiers['claude-opus-5-fast']);
    // a -fast override prices all fast tokens, and leaves the standard tiers alone
    const own = { ...t, overrides: { 'claude-opus-5-fast': [1, 1, 1, 1, 1] } };
    assert.deepEqual(tiersFor(own, 'claude-opus-5', true), []);
    assert.deepEqual(tiersFor(own, 'claude-opus-5', false), t.tiers['claude-opus-5']);
});

test('a fast tier of a threshold the model has no tier for scales from its ordinary price', () => {
    const t = parse(pageWithFast(
        ['| Claude Opus 5 | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok |'],
        ['| Claude Opus 5 / Claude Opus 4.8 | $10 / MTok | $50 / MTok |',
         '| Claude Opus 5 / Claude Opus 4.8 (for prompts over 200K tokens) | $20 / MTok | $100 / MTok |'],
    ));
    assert.deepEqual(t.tiers['claude-opus-5-fast'], [{ above: 200000, price: [20, 25, 40, 2, 100] }]);
    assert.deepEqual(t.tiers['claude-opus-4-8-fast'], [{ above: 200000, price: [20, 25, 40, 2, 100] }]);
    assert.equal(t.tiers['claude-opus-5'], undefined);
});

test('a token wording the parser does not know rejects the page', () => {
    assert.deepEqual(parsePricingPage(page('| Claude Opus 5 (for requests above 200K tokens) | $1 / MTok | $1 / MTok | $1 / MTok | $1 / MTok | $1 / MTok |'), 'x'),
        { ok: false, reason: 'tiers' });
    assert.deepEqual(parsePricingPage(pageWithFast([], ['| Claude Opus 4.8 (for requests above 200K tokens) | $10 / MTok | $50 / MTok |']), 'x'),
        { ok: false, reason: 'tiers' });
});

test('two different ordinary prices for one model reject the page; identical ones do not', () => {
    const row = (p: number) => `| Claude Opus 5 | $${p} / MTok | $${p} / MTok | $${p} / MTok | $${p} / MTok | $${p} / MTok |`;
    assert.deepEqual(parsePricingPage(page(row(5) + '\n' + row(6)), 'x'), { ok: false, reason: 'tiers' });
    assert.equal(parsePricingPage(page(row(5) + '\n' + row(5)), 'x').ok, true);
    const fast = (p: number) => `| Claude Opus 4.8 | $${p} / MTok | $50 / MTok |`;
    assert.deepEqual(parsePricingPage(pageWithFast([], [fast(10), fast(11)]), 'x'), { ok: false, reason: 'tiers' });
});

test('one model at one tier threshold with two prices rejects the page', () => {
    const over = (p: number) => `| Claude Opus 5 (for prompts over 200K tokens) | $${p} / MTok | $${p} / MTok | $${p} / MTok | $${p} / MTok | $${p} / MTok |`;
    assert.deepEqual(parsePricingPage(page(over(7) + '\n' + over(8)), 'x'), { ok: false, reason: 'tiers' });
});

test('a plain row and an "up to" row of one model at different prices reject the page', () => {
    const plain = '| Claude Opus 5 | $5 / MTok | $5 / MTok | $5 / MTok | $5 / MTok | $5 / MTok |';
    const upTo = '| Claude Opus 5 (for prompts up to 200K tokens) | $6 / MTok | $6 / MTok | $6 / MTok | $6 / MTok | $6 / MTok |';
    assert.deepEqual(parsePricingPage(page(plain + '\n' + upTo), 'x'), { ok: false, reason: 'tiers' });
});

test('a link target or bare URL about tokens is not token wording', () => {
    const linked = parse(page('| Claude Opus 5 ([see counting](https://example.com/token-counting)) | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok |'));
    assert.deepEqual(linked.models['claude-opus-5'], [5, 6.25, 10, 0.5, 25]);
    assert.equal(linked.tiers['claude-opus-5'], undefined);
    const bare = parse(page('| Claude Opus 5 (see https://example.com/token-counting) | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok |'));
    assert.deepEqual(bare.models['claude-opus-5'], [5, 6.25, 10, 0.5, 25]);
    // link text still counts
    assert.deepEqual(parsePricingPage(page('| Claude Opus 5 ([for requests above 200K tokens](https://x)) | $1 / MTok | $1 / MTok | $1 / MTok | $1 / MTok | $1 / MTok |'), 'x'),
        { ok: false, reason: 'tiers' });
});

test('tier thresholds: every wording and number form the parser knows', () => {
    const row = (range: string, p: number) => `| Claude Opus 5 (for prompts ${range} tokens) | $${p} / MTok | $${p} / MTok | $${p} / MTok | $${p} / MTok | $${p} / MTok |`;
    const cases: [string, number][] = [
        ['over 100,000', 100000], ['over 100000', 100000], ['over 100K', 100000], ['over 100k', 100000],
        ['over 1M', 1000000], ['over 1.5M', 1500000],
    ];
    for (const [range, above] of cases) {
        const t = parse(page(`${row('up to 1K', 1)}\n${row(range, 2)}`));
        assert.deepEqual(t.models['claude-opus-5'], [1, 1, 1, 1, 1], range);
        assert.deepEqual(t.tiers['claude-opus-5'], [{ above, price: [2, 2, 2, 2, 2] }], range);
    }
    // a range applies above its lower bound and needs the tier that starts at its upper bound
    for (const range of ['100K to 1M', '100K–1M', 'between 100K and 1M']) {
        const t = parse(page(`${row('up to 1K', 1)}\n${row(range, 2)}\n${row('over 1M', 3)}`));
        assert.deepEqual(t.models['claude-opus-5'], [1, 1, 1, 1, 1], range);
        assert.deepEqual(t.tiers['claude-opus-5'], [{ above: 100000, price: [2, 2, 2, 2, 2] }, { above: 1000000, price: [3, 3, 3, 3, 3] }], range);
    }
});

const opus = (range: string, p: number) => `| Claude Opus 5 (for prompts ${range} tokens) | $${p} / MTok | $${p} / MTok | $${p} / MTok | $${p} / MTok | $${p} / MTok |`;

test('a range is closed by an "over" row or another range starting at its upper bound', () => {
    const t = parse(page([opus('up to 100K', 1), opus('100K to 1M', 2), opus('1M to 2M', 3), opus('over 2M', 4)].join('\n')));
    assert.deepEqual(tierThresholds(t), { 'claude-opus-5': [100000, 1000000, 2000000] });
});

test('a range without the tier that starts at its upper bound rejects the page', () => {
    for (const rows of [
        [opus('up to 100K', 1), opus('100K to 200K', 2)],
        [opus('up to 100K', 1), opus('100K to 200K', 2), opus('over 300K', 3)],
        [opus('up to 100K', 1), opus('100K–200K', 2), opus('200K to 1M', 3)],
    ])
        assert.deepEqual(parsePricingPage(page(rows.join('\n')), 'x'), { ok: false, reason: 'tiers' }, rows.join());
    // another model's tier does not close it
    const other = '| Claude Opus 4.8 (for prompts over 200K tokens) | $9 / MTok | $9 / MTok | $9 / MTok | $9 / MTok | $9 / MTok |';
    assert.deepEqual(parsePricingPage(page(`${opus('100K to 200K', 2)}\n${other}`), 'x'), { ok: false, reason: 'tiers' });
    // fast mode rows the same
    const fast = (range: string, p: number) => `| Claude Opus 4.8 (for prompts ${range} tokens) | $${p} / MTok | $${p} / MTok |`;
    assert.deepEqual(parsePricingPage(pageWithFast([], [fast('up to 100K', 10), fast('100K to 200K', 20)]), 'x'), { ok: false, reason: 'tiers' });
    const closed = parse(pageWithFast([], [fast('up to 100K', 10), fast('100K to 200K', 20), fast('over 200K', 30)]));
    assert.deepEqual(tierThresholds(closed), { 'claude-opus-4-8-fast': [100000, 200000] });
});

test('a range whose upper bound is not above its lower bound rejects the page', () => {
    for (const range of ['1M to 100K', '200K to 200K', 'between 200K and 100K'])
        assert.deepEqual(parsePricingPage(page([opus('up to 100K', 1), opus(range, 2), opus('over 100K', 3), opus('over 200K', 4)].join('\n')), 'x'),
            { ok: false, reason: 'tiers' }, range);
});

test('tierThresholds lists every tiered key', () => {
    assert.deepEqual(tierThresholds({ ...BUNDLED, tiers: { a: [{ above: 1, price: [1, 1, 1, 1, 1] }, { above: 5, price: [2, 2, 2, 2, 2] }], 'b-fast': [{ above: 3, price: [1, 1, 1, 1, 1] }] } }),
        { a: [1, 5], 'b-fast': [3] });
    assert.deepEqual(tierThresholds({ ...BUNDLED, tiers: undefined }), {});
});

test('a parenthetical about tokens or prompts that is not wholly one known range rejects the page', () => {
    const row = (paren: string, p = 1) => `| Claude Opus 5 (${paren}) | $${p} / MTok | $${p} / MTok | $${p} / MTok | $${p} / MTok | $${p} / MTok |`;
    for (const paren of ['for prompts up to 200K tokens and over 1M tokens', 'for prompts from 200K to 1M tokens', 'for prompts over 200K'])
        assert.deepEqual(parsePricingPage(page(row(paren)), 'x'), { ok: false, reason: 'tiers' }, paren);
    // surrounding whitespace and a bare range without "for prompts" are fine
    const t = parse(page(`${row('up to 200K tokens')}\n${row('  over 200K tokens ', 2)}`));
    assert.deepEqual(t.models['claude-opus-5'], [1, 1, 1, 1, 1]);
    assert.deepEqual(t.tiers['claude-opus-5'], [{ above: 200000, price: [2, 2, 2, 2, 2] }]);
});

// ---------- the stored table the readers take

const NOW = new Date('2026-12-20T12:00:00Z');
const stored = (date: unknown, input = 1): unknown => ({ date, source: 'x', models: { 'claude-opus-5': [input, 1, 1, 1, 1] }, fast: {}, webSearch: 0.01, tiers: {} });

test('chooseTable: the newest candidate by date; a date that does not parse is older than any that does', () => {
    const { table, badOverrides } = chooseTable([stored('2026-12-18', 2), stored('2026-12-19', 3), stored('nope', 4), stored('2026-12-17', 5)], undefined, NOW);
    assert.equal(table.models['claude-opus-5']![0], 3);
    assert.equal(badOverrides, undefined);
    assert.equal(chooseTable([stored('nope', 4)], undefined, NOW).table.models['claude-opus-5']![0], 4);
});

test('chooseTable: the first of equally new candidates', () => {
    assert.equal(chooseTable([stored('2026-12-19', 2), stored('2026-12-19', 3)], undefined, NOW).table.models['claude-opus-5']![0], 2);
});

test('chooseTable: a table dated over a day ahead is ignored; within a day ahead it counts', () => {
    assert.equal(chooseTable([stored('2026-12-19', 2), stored('2026-12-21T13:00:00Z', 3)], undefined, NOW).table.models['claude-opus-5']![0], 2);
    assert.equal(chooseTable([stored('2026-12-19', 2), stored('2026-12-21T11:00:00Z', 3)], undefined, NOW).table.models['claude-opus-5']![0], 3);
});

test('chooseTable: no candidate with models and a string date: the bundled table', () => {
    const none = [null, 'x', [], { date: '2026-12-19' }, { models: {}, date: 1 }, { models: [], date: '2026-12-19' }];
    assert.deepEqual(chooseTable(none, undefined, NOW).table, storedTable(undefined));
    assert.deepEqual(chooseTable([], undefined, NOW).table, storedTable(undefined));
});

test('chooseTable: the user\'s prices laid over, the stored table\'s own dropped; anything but an object is bad', () => {
    const own = { 'claude-opus-5': [9, 9, 9, 9, 9] };
    const withOwn = { ...(stored('2026-12-19') as object), overrides: { x: [1, 1, 1, 1, 1] } };
    assert.deepEqual(chooseTable([withOwn], { overrides: own }, NOW).table.overrides, own);
    assert.equal(chooseTable([withOwn], undefined, NOW).table.overrides, undefined);
    assert.equal(chooseTable([withOwn], {}, NOW).table.overrides, undefined);
    assert.equal(chooseTable([withOwn], {}, NOW).badOverrides, undefined);
    for (const bad of [null, 'x', 3, { overrides: 'x' }, { overrides: null }]) {
        const r = chooseTable([withOwn], bad, NOW);
        assert.equal(r.badOverrides, true, JSON.stringify(bad));
        assert.equal(r.table.overrides, undefined);
    }
});

test('sourceName: the bundled prices in the language\'s words, a page by its host, anything else as it is', () => {
    assert.equal(sourceName(LANGS.en!, 'bundled'), 'bundled');
    assert.equal(sourceName(LANGS.tr!, 'bundled'), 'paketle gelen');
    assert.equal(sourceName(LANGS.tr!, PRICING_URL), 'platform.claude.com');
    assert.equal(sourceName(LANGS.en!, 'own table'), 'own table');
});
