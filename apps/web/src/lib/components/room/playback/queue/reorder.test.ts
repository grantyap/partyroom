import { describe, expect, test } from "bun:test";
import { moveQueueItem, resolveBeforeItemKey } from "./reorder";

describe("queue reorder helpers", () => {
  test("moves before an anchor, appends on null, and treats unchanged or vanished targets as no-ops", () => {
    const queue = [{ _id: "a" }, { _id: "b" }, { _id: "c" }];
    expect(moveQueueItem(queue, "c", "a")?.map((i) => i._id)).toEqual(["c", "a", "b"]);
    expect(moveQueueItem(queue, "a", null)?.map((i) => i._id)).toEqual(["b", "c", "a"]);
    expect(moveQueueItem(queue, "a", "b")).toBeNull();
    expect(moveQueueItem(queue, "c", null)).toBeNull();
    expect(moveQueueItem(queue, "a", "gone")).toBeNull();
    expect(moveQueueItem(queue, "gone", "b")).toBeNull();
  });

  test("resolves the intended anchor when the head song is promoted during a drag", () => {
    // Drag started with [a, b, c, d]. User drags d to index 1 (before b).
    // Meanwhile, a promotes to current so live queue is [b, c, d].
    const beforeKey = resolveBeforeItemKey(["a", "b", "c", "d"], ["b", "c", "d"], "d", 1);
    expect(beforeKey).toBe("b");
    expect(
      moveQueueItem([{ _id: "b" }, { _id: "c" }, { _id: "d" }], "d", beforeKey!)?.map((i) => i._id),
    ).toEqual(["d", "b", "c"]);
  });

  test("falls forward to the next surviving anchor or appends when anchors vanish mid-drag", () => {
    // Drag started with [a, b, c, d]. User drags d to index 1 (before b),
    // and both a and b vanish before drop -> falls forward to c.
    expect(resolveBeforeItemKey(["a", "b", "c", "d"], ["c", "d"], "d", 1)).toBe("c");
    // Dropping at end appends (null).
    expect(resolveBeforeItemKey(["a", "b", "c"], ["a", "b", "c"], "a", 2)).toBeNull();
    // If the dragged item itself promoted/disappeared, returns undefined.
    expect(resolveBeforeItemKey(["a", "b", "c"], ["b", "c"], "a", 1)).toBeUndefined();
  });
});
