/**
 * PROD-DATA-SYNC-001: Supabase(PostgREST)는 한 번에 최대 1,000행만 돌려준다(db-max-rows).
 * 그보다 많을 수 있는 조회는 이 함수로 범위(range)를 나눠 끝까지 가져온다.
 * build 는 같은 정렬 기준(order)을 가진 쿼리를 만들어야 페이지가 겹치거나 빠지지 않는다.
 */
const PAGE_SIZE = 1000;

export async function fetchAllRows<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<{ data: T[]; error: { message: string } | null }> {
  const all: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await build(from, from + PAGE_SIZE - 1);
    if (error) return { data: all, error };
    const rows = data ?? [];
    all.push(...rows);
    if (rows.length < PAGE_SIZE) return { data: all, error: null };
  }
}

/** .in() 에 넣는 id 목록이 길면 URL 이 너무 길어지므로 나눠서 쓴다. */
export function chunk<T>(items: T[], size = 200): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
