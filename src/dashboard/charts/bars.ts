// The bars of a chart as one tab stop (the daily chart, a project's days): the tab key reaches the bar last focused,
// else the last one; the arrow keys, Home and End move the focus (keys.ts); the bar whose details show is the one
// hovered, else the one focused. Spread bar(i) on each bar and onMouseLeave on their container. In a grid of `columns`
// (the heat map), up and down move a row.
import { useState } from 'preact/hooks';
import { moveFocus } from '../keys.ts';

export function useBars(n: number, within: string, items: string, columns = 1) {
    const [hover, setHover] = useState<number>();
    const [focused, setFocused] = useState<number>();
    const [stop, setStop] = useState<number>();
    const tab = Math.min(stop ?? n - 1, n - 1);
    return {
        shown: hover,
        onMouseLeave: () => setHover(focused),
        bar: (i: number) => ({
            tabindex: i === tab ? 0 : -1,
            onMouseEnter: () => setHover(i),
            onFocus: () => {
                setFocused(i);
                setStop(i);
                setHover(i);
            },
            onBlur: () => {
                setFocused(undefined);
                setHover(undefined);
            },
            onKeyDown: (e: KeyboardEvent) => moveFocus(e, within, items, columns),
        }),
    };
}
