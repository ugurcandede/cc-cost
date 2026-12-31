// The agents and tools screen (prototype Attribution.dc.html): what the main thread and each subagent cost, then each
// skill and each MCP server, from view.attribution() for the selection. A call can count in more than one group.
import { h } from 'preact';
import { attribution, type Selection } from '../../core/view.ts';
import { int, pct, usd } from '../format.ts';
import { fill, type Texts } from '../i18n.ts';
import { cut } from '../parts.ts';

export interface AttributionProps {
    t: Texts;
    sel: Selection;
}

type Line = ReturnType<typeof attribution>['agents'][number];

export function Attribution({ t, sel }: AttributionProps) {
    const A = t.at;
    const a = attribution(sel);
    const group = (cls: string, title: string, sub: string, lines: Line[], none: string) => {
        const top = lines[0]?.cost; // a group whose costliest line cost nothing draws no bars
        return h('section', { class: `card ${cls}`, 'aria-label': title },
            h('h2', null, title),
            h('p', { class: 'sub' }, sub),
            lines.length
                ? h('ul', { class: 'groups-list' }, lines.map((l) => h('li', null,
                    h('p', { class: 'group-line' },
                        cut(l.name === 'main' ? t.main : l.name, 'name'),
                        h('span', { class: 'muted' }, fill(l.calls === 1 ? A.calls.one : A.calls.other, { n: int(l.calls) })),
                        h('span', { class: 'mono' }, usd(l.cost)), h('span', { class: 'share' }, pct(l.share))),
                    h('div', { class: 'meter', 'aria-hidden': 'true' }, h('div', { style: { width: `${top ? (l.cost / top) * 100 : 0}%` } })))))
                : h('p', { class: 'muted' }, none));
    };
    return h('div', { class: 'attribution' },
        h('p', { class: 'intro' }, A.intro),
        h('div', { class: 'groups-grid' },
            group('agents', A.agents, fill(A.agentsSub, { pct: pct(a.total ? (a.subagents / a.total) * 100 : 0) }), a.agents, t.ov.noUsage),
            group('skills', A.skills, A.skillsSub, a.skills, A.noSkills),
            group('mcp', A.mcp, A.mcpSub, a.mcp, A.noMcp)));
}
