export function moveQueueItem<T extends { _id: string }>(
  queue: readonly T[],
  queueItemKey: string,
  beforeItemKey: string | null,
): T[] | null {
  const moving = queue.find((item) => item._id === queueItemKey);
  if (!moving) return null;
  const remaining = queue.filter((item) => item._id !== queueItemKey);
  const targetIndex =
    beforeItemKey === null
      ? remaining.length
      : remaining.findIndex((item) => item._id === beforeItemKey);
  if (targetIndex < 0) return null;
  const reordered = [...remaining.slice(0, targetIndex), moving, ...remaining.slice(targetIndex)];
  if (reordered.every((item, index) => item._id === queue[index]!._id)) return null;
  return reordered;
}

/**
 * Resolves the target anchor (`beforeItemKey`, or `null` to append) against the
 * live queue even if items were promoted or removed mid-drag. Returns `undefined`
 * when the dragged item is no longer in the live queue.
 */
export function resolveBeforeItemKey(
  dragStartKeys: readonly string[],
  liveKeys: readonly string[],
  movingKey: string,
  targetIndex: number,
): string | null | undefined {
  const liveSet = new Set(liveKeys);
  if (!liveSet.has(movingKey)) return undefined;

  const base = dragStartKeys.length > 0 ? dragStartKeys : liveKeys;
  const withoutMoving = base.filter((key) => key !== movingKey);
  const clampedIndex = Math.max(0, Math.min(targetIndex, withoutMoving.length));
  for (let index = clampedIndex; index < withoutMoving.length; index += 1) {
    const candidate = withoutMoving[index]!;
    if (liveSet.has(candidate)) return candidate;
  }
  return null;
}
