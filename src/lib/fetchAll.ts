const PAGE = 1000;

/** The API caps a response at 1000 rows; page until a short page comes back. `build` must order by a unique key. */
export async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw error;
    const rows = data as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}
