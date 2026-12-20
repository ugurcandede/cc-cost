// Lists and charts that are one tab stop, as the daily chart's bars: the arrow keys, Home and End move the focus among
// the elements matching `items` inside the closest `within`; any other key is left to the page. In a grid of `columns`
// (the heat map), up and down move a row; a move past either end stays where it is.
export function moveFocus(e: KeyboardEvent, within: string, items: string, columns = 1): void {
    const all = [...(e.currentTarget as Element).closest(within)!.querySelectorAll<HTMLElement>(items)];
    const i = all.indexOf(e.currentTarget as HTMLElement);
    const to = ({ ArrowLeft: i - 1, ArrowUp: i - columns, ArrowRight: i + 1, ArrowDown: i + columns, Home: 0, End: all.length - 1 } as Record<string, number>)[e.key];
    if (to === undefined) return;
    e.preventDefault();
    all[to >= 0 && to < all.length ? to : i]!.focus();
}
