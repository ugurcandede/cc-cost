// View Transitions around the user's own changes (style.css, under <html data-motion="…">): 'screen' for the screen,
// the period, the account, the filters, the sort and the split; 'theme' for the theme; 'side' for the docked sidebar's
// fold. The browser captures the page, the update runs, the new page fades in. Without View Transitions, or for
// 'screen' and 'side' under reduced motion, the update runs directly. A change made while a transition runs is applied
// after that transition's update, without one of its own, so the last change always wins. An update waits for Preact
// with a task, never an animation frame: none run while the browser waits for it.
export type MotionKind = 'screen' | 'theme' | 'side';
export type Motion = (kind: MotionKind, update: () => void | Promise<void>) => void;

export function makeMotion(win: Window): Motion {
    const doc = win.document;
    // while a transition runs: its update, then each change made since, in order
    let chain: Promise<void> | undefined;
    return (kind, update) => {
        if (chain) {
            chain = chain.then(update).catch(() => {});
            return;
        }
        if (!('startViewTransition' in doc) || (kind !== 'theme' && win.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
            (async () => update())().catch(() => {}); // run now; a failure, thrown or rejected, goes no further
            return;
        }
        const root = doc.documentElement;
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
