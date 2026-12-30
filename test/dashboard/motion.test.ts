import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { makeMotion, type MotionKind } from '../../src/dashboard/motion.ts';

// happy-dom has no View Transitions: a stand-in startViewTransition whose update the test runs, and whose end it
// decides (ended, or skipped: every promise rejected, as a browser does)

let win: Window;
beforeEach(() => {
    win = new Window();
});
afterEach(async () => {
    await win.happyDOM.close();
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const root = () => win.document.documentElement as unknown as HTMLElement;

function transitions(reduced = false) {
    const started: { motion?: string; run(): Promise<void>; end(skipped?: boolean): Promise<void> }[] = [];
    const media = win.matchMedia.bind(win);
    win.matchMedia = ((q: string) => (q === '(prefers-reduced-motion: reduce)' ? { matches: reduced } : media(q))) as typeof win.matchMedia;
    (win.document as unknown as { startViewTransition: unknown }).startViewTransition = (update: () => Promise<void> | void) => {
        let run!: () => Promise<void>;
        let end!: (skipped?: boolean) => void;
        const updateCallbackDone = new Promise<void>((resolve, reject) => {
            run = async () => {
                try {
                    await update();
                    resolve();
                } catch (e) {
                    reject(e);
                }
                await tick();
            };
        });
        const finished = new Promise<void>((resolve, reject) => {
            end = (skipped) => (skipped ? reject(new Error('skipped')) : resolve());
        });
        const ready = finished.then(() => {});
        started.push({ motion: root().dataset.motion, run, end: async (skipped) => {
            end(skipped);
            await tick();
        } });
        return { updateCallbackDone, ready, finished, skipTransition: () => {} };
    };
    return started;
}

const motionOf = () => makeMotion(win as unknown as globalThis.Window);

test('without View Transitions every update runs at once, and <html> is left alone', () => {
    const motion = motionOf();
    const ran: MotionKind[] = [];
    for (const kind of ['screen', 'theme'] as const) motion(kind, () => void ran.push(kind));
    assert.deepEqual(ran, ['screen', 'theme']);
    assert.equal(root().hasAttribute('data-motion'), false);
});

test('with them: <html data-motion> names the kind while the transition runs, and the update runs inside it', async () => {
    for (const kind of ['screen', 'theme'] as const) {
        const started = transitions();
        const motion = motionOf();
        let ran = 0;
        motion(kind, () => void ran++);
        assert.deepEqual([started.length, started[0]!.motion, ran], [1, kind, 0]);
        await started[0]!.run();
        assert.equal(ran, 1);
        assert.equal(root().dataset.motion, kind);
        await started[0]!.end();
        assert.equal(root().hasAttribute('data-motion'), false, kind);
    }
});

test('under reduced motion the screen changes at once; the theme still cross-fades (style.css keeps it short)', async () => {
    const started = transitions(true);
    const motion = motionOf();
    const ran: MotionKind[] = [];
    motion('screen', () => void ran.push('screen'));
    assert.deepEqual([ran, started.length], [['screen'], 0]);
    motion('theme', () => void ran.push('theme'));
    assert.deepEqual(started.map((s) => s.motion), ['theme']);
});

test('a change in place: no transition, the update at once, then the live screen fades up from half, <html data-motion="change"> for 160 ms; no fade under reduced motion; a failure goes no further', async () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    for (const reduced of [false, true]) {
        const started = transitions(reduced);
        win.document.body.innerHTML = '<section class="screen"></section>';
        const fades: unknown[] = [];
        (win.document.querySelector('.screen') as unknown as { animate: unknown }).animate = (...args: unknown[]) => void fades.push(args);
        const motion = motionOf();
        let ran = 0;
        motion('change', async () => {
            ran++;
            await tick();
        });
        assert.deepEqual([ran, root().dataset.motion], [1, 'change'], 'at once');
        await tick();
        await tick();
        assert.equal(started.length, 0);
        assert.deepEqual(fades, reduced ? [] : [[[{ opacity: 0.5 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' }]]);
        await wait(200);
        assert.equal(root().hasAttribute('data-motion'), false);
        fades.length = 0;
        motion('change', () => {
            throw new Error('broken');
        });
        motion('change', () => Promise.reject(new Error('broken later')));
        await tick();
        assert.deepEqual([fades, root().hasAttribute('data-motion')], [[], false]);
    }
    // a transition begun while a change fades keeps its own <html data-motion>
    const started = transitions();
    win.document.body.innerHTML = '<section class="screen"></section>';
    (win.document.querySelector('.screen') as unknown as { animate: unknown }).animate = () => {};
    const motion = motionOf();
    motion('change', () => {});
    await tick();
    motion('theme', () => {});
    await wait(200);
    assert.equal(root().dataset.motion, 'theme');
    await started[0]!.run();
    await started[0]!.end();
    assert.equal(root().hasAttribute('data-motion'), false);
});

test('changes made while a transition runs: applied in order after its update, without one of their own; then a new one starts', async () => {
    const started = transitions();
    const motion = motionOf();
    const ran: string[] = [];
    motion('screen', async () => {
        ran.push('first');
        await tick();
    });
    motion('theme', () => void ran.push('second'));
    motion('screen', () => void ran.push('third'));
    await tick();
    assert.deepEqual(ran, [], 'none before the first update');
    await started[0]!.run();
    await tick();
    assert.deepEqual(ran, ['first', 'second', 'third']);
    // while it still animates, a change is applied at once
    motion('theme', () => void ran.push('fourth'));
    await tick();
    assert.equal(ran.at(-1), 'fourth');
    assert.equal(started.length, 1);
    await started[0]!.end();
    motion('theme', () => void ran.push('fifth'));
    assert.deepEqual(started.map((s) => s.motion), ['screen', 'theme']);
});

test('a skipped transition, or an update that fails, leaves no rejection unhandled and <html> clean; what follows still runs', async () => {
    const unhandled: unknown[] = [];
    const listen = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', listen);
    try {
        // without View Transitions, an update that fails later, or at once: run there and then, its throw kept in
        motionOf()('screen', () => Promise.reject(new Error('broken')));
        let threw = false;
        assert.doesNotThrow(() => motionOf()('screen', () => {
            threw = true;
            throw new Error('broken at once');
        }));
        assert.equal(threw, true, 'run synchronously');
        const started = transitions();
        const motion = motionOf();
        const ran: string[] = [];
        motion('screen', () => {
            throw new Error('broken');
        });
        motion('screen', () => {
            throw new Error('broken too');
        });
        motion('theme', () => void ran.push('after'));
        await started[0]!.run();
        await tick();
        assert.deepEqual(ran, ['after']);
        await started[0]!.end(true);
        assert.equal(root().hasAttribute('data-motion'), false);
        await tick();
        assert.deepEqual(unhandled, []);
    } finally {
        process.off('unhandledRejection', listen);
    }
});
