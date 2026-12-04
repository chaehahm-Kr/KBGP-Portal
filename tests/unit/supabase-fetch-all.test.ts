import { describe, expect, it } from "vitest";
import { chunk, fetchAllRows } from "@/lib/supabase/fetch-all";

describe("fetchAllRows", () => {
  it("keeps paging past the 1,000-row cap until a short page", async () => {
    const total = 2345;
    const calls: Array<[number, number]> = [];
    const { data, error } = await fetchAllRows<number>(async (from, to) => {
      calls.push([from, to]);
      const rows = Array.from({ length: Math.max(0, Math.min(to, total - 1) - from + 1) }, (_, i) => from + i);
      return { data: rows, error: null };
    });
    expect(error).toBeNull();
    expect(data).toHaveLength(total);
    expect(calls).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it("returns rows loaded so far with the error", async () => {
    let n = 0;
    const { data, error } = await fetchAllRows<number>(async () => {
      n++;
      return n === 1 ? { data: Array(1000).fill(1), error: null } : { data: null, error: { message: "boom" } };
    });
    expect(data).toHaveLength(1000);
    expect(error?.message).toBe("boom");
  });
});

describe("chunk", () => {
  it("splits ids into fixed-size groups", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});
