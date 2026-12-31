// What did not load, said above every screen: each file left out, each machine still in 2.0's form, the user's own
// prices when they do not read, and over HTTP what a server that refuses the data files as scripts needs. The user can
// hide them until they change: the page remembers which set it was hidden for (its key, in any language).
import { h } from 'preact';
import { useRef, useState } from 'preact/hooks';
import type { Loaded } from './load.ts';
import { fill, type Texts } from './i18n.ts';

export const noticeTexts = (t: Texts, loaded: Loaded, http: boolean): string[] => [
    ...loaded.problems.map((p) => fill(t.notice[p.kind], { file: p.file })),
    ...loaded.old.map((machine) => fill(t.notice.old, { machine })),
    ...(loaded.badOverrides ? [t.notice.badOverrides] : []),
    ...(http && loaded.problems.some((p) => p.kind === 'missing') ? [t.notice.nosniff] : []),
];

export const noticeKey = (loaded: Loaded, http: boolean): string =>
    JSON.stringify([loaded.problems.map((p) => [p.kind, p.file]), loaded.old, !!loaded.badOverrides, http && loaded.problems.some((p) => p.kind === 'missing')]);

// Hidden by its button: the banner fades out (none under reduced motion), then is gone while the notices stay the same,
// and the focus goes to the screen's heading
export function Notices({ t, loaded, http, hidden, onHide }: { t: Texts; loaded: Loaded; http: boolean; hidden?: string; onHide(key: string): void }) {
    const list = noticeTexts(t, loaded, http);
    const key = noticeKey(loaded, http);
    const [hiding, setHiding] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    if (!list.length || key === hidden) return null;
    const close = () => {
        const doc = box.current!.ownerDocument;
        const done = () => {
            setHiding(false);
            onHide(key);
            doc.querySelector<HTMLElement>('.head h1')!.focus();
        };
        if (doc.defaultView!.matchMedia('(prefers-reduced-motion: reduce)').matches) return done();
        setHiding(true);
        doc.defaultView!.setTimeout(done, 120);
    };
    return h('div', { class: `notices${hiding ? ' hiding' : ''}`, role: 'status', ref: box },
        h('ul', null, list.map((text) => h('li', null, text))),
        h('button', { type: 'button', class: 'notices-close', 'aria-label': t.hideNotices, title: t.hideNotices, onClick: close },
            h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'aria-hidden': 'true' },
                h('path', { d: 'M6 6l12 12M18 6L6 18' }))));
}
