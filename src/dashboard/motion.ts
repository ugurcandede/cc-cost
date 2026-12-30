// The user's own changes. 'screen' (another screen) and 'theme' run in a View Transition (style.css, under
// <html data-motion="…">): the browser captures the page, the update runs, the new page fades in. Without View
// Transitions, or for 'screen' under reduced motion, the update runs directly. 'change' (the period, the account, the
// filters and their reset, the sort, the split) changes the page in place, with no picture of it that a shorter page
// could leave misaligned: the live screen fades up from half once drawn, not under reduced motion. A change made while
// a transition runs is applied after that transition's update, without one of its own, so the last change always wins.
// An update waits for Preact with a task, never an animation frame: none run while the browser waits for it.
export type MotionKind = 'screen' | 'theme' | 'change';
export type Motion = (kind: MotionKind, update: () => void | Promise<void>) => void;

export function makeMotion(win: Window): Motion {
    const doc = win.document;
    // while a transition runs: its update, then each change made since, in order
    let chain: Promise<void> | undefined;
    const reduced = () => win.matchMedia('(prefers-reduced-motion: reduce)').matches;
    return (kind, update) => {
        if (chain) {
            chain = chain.then(update).catch(() => {});
            return;
        }
        const root = doc.documentElement;
        if (kind === 'change') {
            // <html data-motion="change"> for the fade's 160 ms, so the marks a pick moves switch at once (style.css)
            root.dataset.motion = kind;
            (async () => {
                try {
                    await update();
                    if (!reduced()) doc.querySelector('.screen')!.animate([{ opacity: 0.5 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
                    await new Promise((r) => win.setTimeout(r, 160));
                } finally {
                    if (root.dataset.motion === kind) delete root.dataset.motion;
                }
            })().catch(() => {});
            return;
        }
        if (!('startViewTransition' in doc) || (kind === 'screen' && reduced())) {
            (async () => update())().catch(() => {}); // run now; a failure, thrown or rejected, goes no further
            return;
        }
        root.dataset.motion = kind;
        const vt = doc.startViewTransition(update);
        chain = vt.updateCallbackDone.catch(() => {});
        vt.ready.catch(() => {});
        vt.finished.finally(() => {
            delete root.dataset.motion;
            chain = undefined;
        }).catch(() => {});
    };
}
