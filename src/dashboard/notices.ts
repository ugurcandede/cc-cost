// What did not load, said above every screen: each file left out, each machine still in 2.0's form, the user's own
// prices when they do not read, and over HTTP what a server that refuses the data files as scripts needs.
import { h } from 'preact';
import type { Loaded } from './load.ts';
import { fill, type Texts } from './i18n.ts';

export const noticeTexts = (t: Texts, loaded: Loaded, http: boolean): string[] => [
    ...loaded.problems.map((p) => fill(t.notice[p.kind], { file: p.file })),
    ...loaded.old.map((machine) => fill(t.notice.old, { machine })),
    ...(loaded.badOverrides ? [t.notice.badOverrides] : []),
    ...(http && loaded.problems.some((p) => p.kind === 'missing') ? [t.notice.nosniff] : []),
];

export function Notices({ t, loaded, http }: { t: Texts; loaded: Loaded; http: boolean }) {
    const list = noticeTexts(t, loaded, http);
    return list.length ? h('ul', { class: 'notices', role: 'status' }, list.map((text) => h('li', null, text))) : null;
}
