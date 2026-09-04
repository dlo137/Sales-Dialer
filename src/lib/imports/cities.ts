import type { ImportRowInput } from "@/lib/imports/types";

/**
 * Grouping import rows by city, so part of a regional export can be brought in
 * without the rest.
 *
 * Selection is opt-in: nothing is chosen to begin with, and a city only comes
 * in once the user picks it. Import is the moment a mistake is expensive — the
 * rows land in the database and have to be dialed or deleted — so the default
 * is to bring in nothing rather than everything.
 */

/** Cities are matched on their trimmed text; "" is the no-city bucket. */
export function cityKey(value: string | undefined | null): string {
  return (value ?? "").trim();
}

/** Distinct cities with their row counts, commonest first, then alphabetical. */
export function countCities(rows: ImportRowInput[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = cityKey(row.city);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/**
 * The rows a city selection lets through, each paired with its index in the
 * original array so an editable preview can still write back to the right row.
 *
 * Passing `null` for `selected` means there is no city choice to make — the
 * file has one city or none — and every row comes through. An empty set is a
 * real selection of nothing, and yields nothing.
 */
export function includedRows(
  rows: ImportRowInput[],
  selected: ReadonlySet<string> | null,
): { row: ImportRowInput; index: number }[] {
  const all = rows.map((row, index) => ({ row, index }));
  if (selected === null) return all;
  return all.filter(({ row }) => selected.has(cityKey(row.city)));
}
