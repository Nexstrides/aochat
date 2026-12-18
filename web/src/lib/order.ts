/** The ids with one of them moved to a new place, counted in the list it ends up in. */
export function moveTo(ids: readonly string[], id: string, index: number): string[] {
  const from = ids.indexOf(id);
  if (from < 0) return [...ids];
  const rest = ids.filter((x) => x !== id);
  const to = Math.max(0, Math.min(Math.trunc(index), rest.length));
  return [...rest.slice(0, to), id, ...rest.slice(to)];
}

/**
 * Where an item ends up when it is dropped into a gap: gap 0 is before the first item,
 * gap n after the last. Dropping it next to itself leaves it where it is.
 */
export function indexForGap(ids: readonly string[], id: string, gap: number): number {
  const from = ids.indexOf(id);
  return from >= 0 && gap > from ? gap - 1 : gap;
}

/** Items in the order of the given ids. Items not named keep their order and come last. */
export function inOrder<T extends { id: string }>(items: readonly T[], ids: readonly string[]): T[] {
  const place = new Map(ids.map((id, i) => [id, i]));
  return items
    .map((item, i) => ({ item, key: place.get(item.id) ?? ids.length + i }))
    .sort((a, b) => a.key - b.key)
    .map((x) => x.item);
}
