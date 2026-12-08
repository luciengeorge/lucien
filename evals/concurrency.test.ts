import { describe, expect, it } from "vitest";

import { mapWithConcurrency } from "./concurrency";

describe("mapWithConcurrency", () => {
  it("returns an empty array for empty input", async () => {
    const out = await mapWithConcurrency([], 4, async (n: number) => n * 2);
    expect(out).toEqual([]);
  });

  it("preserves input order even when slower items finish later", async () => {
    const delays = [40, 5, 25, 1, 15];
    const out = await mapWithConcurrency(delays, 3, async (ms, index) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return `${index}:${ms}`;
    });
    expect(out).toEqual(["0:40", "1:5", "2:25", "3:1", "4:15"]);
  });

  it("never exceeds the requested concurrency limit", async () => {
    let active = 0;
    let peak = 0;
    const items = Array.from({ length: 12 }, (_, i) => i);

    const out = await mapWithConcurrency(items, 3, async (item) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return item * 10;
    });

    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThan(1);
    expect(out).toEqual(items.map((n) => n * 10));
  });

  it("clamps non-positive concurrency to 1", async () => {
    const out = await mapWithConcurrency([1, 2, 3], 0, async (n) => n + 1);
    expect(out).toEqual([2, 3, 4]);
  });
});
