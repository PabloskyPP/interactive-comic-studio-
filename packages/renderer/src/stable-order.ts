export function stableZOrder<T extends { zIndex: number }>(items: readonly T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((left, right) => left.item.zIndex - right.item.zIndex || left.index - right.index)
    .map(({ item }) => item);
}
