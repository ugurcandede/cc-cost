import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fill, LANGS, texts } from '../../src/i18n/index.ts';

// Walk two dictionaries in parallel; every string must use the same {placeholders}.
function compare(a: unknown, b: unknown, where: string) {
    if (typeof a === 'string') {
        assert.equal(typeof b, 'string', where);
        const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
        assert.deepEqual(vars(b as string), vars(a), `placeholders differ at ${where}`);
        return;
    }
    if (Array.isArray(a)) {
        assert.ok(Array.isArray(b) && b.length === a.length, `array length differs at ${where}`);
        a.forEach((v, i) => compare(v, (b as unknown[])[i], `${where}[${i}]`));
        return;
    }
    const ka = Object.keys(a as object).sort(), kb = Object.keys(b as object).sort();
    assert.deepEqual(kb, ka, `keys differ at ${where}`);
    for (const k of ka) compare((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${where}.${k}`);
}

test('every language mirrors English', () => {
    assert.deepEqual(Object.keys(LANGS).sort(), ['en', 'tr']);
    for (const [lang, dict] of Object.entries(LANGS)) compare(LANGS.en, dict, lang);
});

test('texts: the language asked for, English for any other', () => {
    assert.equal(texts('tr').langName, 'Türkçe');
    assert.equal(texts('en').langName, 'English');
    assert.equal(texts('de'), LANGS.en);
    assert.equal(texts(''), LANGS.en);
});

test('the keys 3.0 no longer uses are gone', () => {
    for (const dict of Object.values(LANGS)) {
        for (const key of ['serving', 'remoteSynced', 'snapshot', 'kept']) assert.equal(key in dict, false, key);
        // the 2.0 page's texts
        for (const key of ['title', 'heroNote', 'whereCostSub', 'sessionsSub', 'openWith', 'allRecords']) assert.equal(key in dict.dash, false, key);
        // the page's texts dropped before the 3.0 release
        assert.equal('where' in dict.dash.ss, false, 'dash.ss.where');
    }
});

test('fill: placeholders replaced, unknown ones left as they are', () => {
    assert.equal(fill('{a} and {b}, {a}', { a: 1, b: 'two' }), '1 and two, 1');
    assert.equal(fill('{a} and {missing}', { a: 0 }), '0 and {missing}');
    assert.equal(fill('no vars {x}'), 'no vars {x}');
});

test('fill: a pair of forms by the count n, one for 1 and other for any other', () => {
    const forms = { one: '{n} note', other: '{n} notes' };
    assert.deepEqual([0, 1, 2].map((n) => fill(forms, { n })), ['0 notes', '1 note', '2 notes']);
    assert.equal(fill(forms), '{n} notes');
});
