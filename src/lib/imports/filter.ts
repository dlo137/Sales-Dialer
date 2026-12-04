/**
 * Filtering an uploaded sheet before anything is imported.
 *
 * Filters run on the raw rows, column by column, so any column in the file can
 * be filtered on, whether or not it is mapped to a lead field. Values are
 * compared trimmed and case-insensitive: "RALEIGH ", "Raleigh" and "raleigh"
 * are one value.
 *
 * Several filters are AND-ed together. The screen offers one at a time for
 * now, but the state is already a list so more can be added later.
 */

export type RawRow = Record<string, unknown>;

export type TextOp = "contains" | "startsWith" | "equals";

export type RowFilter =
  | {
      column: string;
      mode: "values";
      /** Normalized values to keep; "" keeps the blank cells. */
      values: string[];
    }
  | {
      column: string;
      mode: "text";
      op: TextOp;
      text: string;
    };

/** Above this many distinct non-empty values, a checklist stops being usable. */
export const VALUE_LIST_LIMIT = 500;

export const TEXT_OP_LABELS: Record<TextOp, string> = {
  contains: "Contains",
  startsWith: "Starts with",
  equals: "Is exactly",
};

/**
 * How two cells are compared: trimmed, lowercase, inner spaces collapsed (a
 * non-breaking space counts as one), so "New  Bern" and "new bern" are one
 * city. "" is a blank cell.
 */
export function normalizeCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\s+/g, " ").trim().toLowerCase();
}

export type ColumnValue = {
  /** Normalized, as stored in a filter. "" is the blank entry. */
  key: string;
  /** The commonest original spelling, trimmed, for display. */
  label: string;
  count: number;
};

export type ColumnProfile = {
  column: string;
  /** Distinct non-empty values. */
  distinct: number;
  emptyCount: number;
  /** Non-empty values, commonest first; blanks are counted in `emptyCount`. */
  values: ColumnValue[];
  /** A few non-empty values, in file order, to show what the column holds. */
  samples: string[];
};

/**
 * Distinct values and counts for one column, in one pass over the rows.
 *
 * Callers should go through `profileColumn`, which remembers the answer, so a
 * 50,000-row file is only counted once per column, and only for the columns
 * someone actually looks at.
 */
export function buildProfile(rows: readonly RawRow[], column: string): ColumnProfile {
  const counts = new Map<string, { count: number; spellings: Map<string, number> }>();
  const samples: string[] = [];
  let emptyCount = 0;

  for (const row of rows) {
    const raw = row[column];
    const display = raw === null || raw === undefined ? "" : String(raw).trim();
    if (!display) {
      emptyCount++;
      continue;
    }
    if (samples.length < 3 && !samples.includes(display)) samples.push(display);
    const key = display.toLowerCase();
    let entry = counts.get(key);
    if (!entry) {
      entry = { count: 0, spellings: new Map() };
      counts.set(key, entry);
    }
    entry.count++;
    entry.spellings.set(display, (entry.spellings.get(display) ?? 0) + 1);
  }

  const values: ColumnValue[] = [];
  for (const [key, { count, spellings }] of counts) {
    let label = key;
    let best = -1;
    for (const [spelling, n] of spellings) {
      if (n > best) {
        best = n;
        label = spelling;
      }
    }
    values.push({ key, label, count });
  }
  values.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  return { column, distinct: values.length, emptyCount, values, samples };
}

const profiles = new WeakMap<readonly RawRow[], Map<string, ColumnProfile>>();

/** `buildProfile`, remembered per sheet and column. */
export function profileColumn(rows: readonly RawRow[], column: string): ColumnProfile {
  let perSheet = profiles.get(rows);
  if (!perSheet) {
    perSheet = new Map();
    profiles.set(rows, perSheet);
  }
  let profile = perSheet.get(column);
  if (!profile) {
    profile = buildProfile(rows, column);
    perSheet.set(column, profile);
  }
  return profile;
}

/** Already counted, without counting it now. */
export function cachedProfile(rows: readonly RawRow[], column: string): ColumnProfile | undefined {
  return profiles.get(rows)?.get(column);
}

/** Checklist for a column with a manageable number of values, text match past that. */
export function modeFor(profile: ColumnProfile): RowFilter["mode"] {
  return profile.distinct <= VALUE_LIST_LIMIT ? "values" : "text";
}

/** Whether one cell passes one filter. */
export function cellMatches(value: unknown, filter: RowFilter): boolean {
  const cell = normalizeCell(value);
  if (filter.mode === "values") return filter.values.includes(cell);

  const text = filter.text.trim().toLowerCase();
  // No text yet is no filter at all, rather than a filter that matches nothing.
  if (!text) return true;
  if (!cell) return false;
  switch (filter.op) {
    case "contains":
      return cell.includes(text);
    case "startsWith":
      return cell.startsWith(text);
    case "equals":
      return cell === text;
  }
}

/** A value filter checked by set lookup, so thousands of chosen values stay fast. */
function compile(filter: RowFilter): (row: RawRow) => boolean {
  if (filter.mode === "values") {
    const keep = new Set(filter.values);
    return (row) => keep.has(normalizeCell(row[filter.column]));
  }
  return (row) => cellMatches(row[filter.column], filter);
}

/** Indexes of the rows every filter lets through, in file order. */
export function filterRowIndexes(rows: readonly RawRow[], filters: readonly RowFilter[]): number[] {
  const tests = filters.map(compile);
  const out: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    if (tests.every((test) => test(rows[i]))) out.push(i);
  }
  return out;
}

/** How many rows match, without building the list. */
export function countMatches(rows: readonly RawRow[], filters: readonly RowFilter[]): number {
  const tests = filters.map(compile);
  let n = 0;
  for (const row of rows) if (tests.every((test) => test(row))) n++;
  return n;
}

/**
 * One line describing a filter: "City is Raleigh, Durham +3" or
 * "Last name contains 'smith'". `profile` supplies the display spellings.
 */
export function describeFilter(filter: RowFilter, profile?: ColumnProfile): string {
  if (filter.mode === "text") {
    return `${filter.column} ${TEXT_OP_LABELS[filter.op].toLowerCase()} '${filter.text.trim()}'`;
  }
  const labels = new Map(profile?.values.map((v) => [v.key, v.label]));
  const names = filter.values.map((key) => (key === "" ? "(Empty)" : (labels.get(key) ?? key)));
  const shown = names.slice(0, 2).join(", ");
  const more = names.length > 2 ? ` +${names.length - 2}` : "";
  return `${filter.column} is ${shown}${more}`;
}

const sampleCache = new WeakMap<readonly RawRow[], Map<string, string[]>>();

/**
 * Up to three different non-empty values from a column, in file order. Stops
 * as soon as it has them, so it is cheap enough to show for every column.
 */
export function sampleValues(rows: readonly RawRow[], column: string): string[] {
  let perSheet = sampleCache.get(rows);
  if (!perSheet) {
    perSheet = new Map();
    sampleCache.set(rows, perSheet);
  }
  const known = perSheet.get(column);
  if (known) return known;

  const samples: string[] = [];
  for (const row of rows) {
    const raw = row[column];
    const value = raw === null || raw === undefined ? "" : String(raw).trim();
    if (value && !samples.includes(value)) samples.push(value);
    if (samples.length >= 3) break;
  }
  perSheet.set(column, samples);
  return samples;
}
