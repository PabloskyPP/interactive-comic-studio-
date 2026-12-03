export function stableZOrder<T extends { zIndex: number }>(items: readonly T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((left, right) => left.item.zIndex - right.item.zIndex || left.index - right.index)
    .map(({ item }) => item);
}

/** Visual stacking order of instances (bottom to top): `transform.zIndex`, then declaration order. */
export function stableInstanceOrder<T extends { transform: { zIndex: number } }>(instances: readonly T[]): T[] {
  return stableZOrder(instances.map((instance) => ({ item: instance, zIndex: instance.transform.zIndex })))
    .map(({ item }) => item);
}
