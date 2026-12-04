/**
 * Column detection for spreadsheet imports.
 *
 * Header text is normalized (lowercased, punctuation stripped) and matched
 * against per-field alias lists. Exact alias matches win over fuzzy ones, and
 * every guess is shown to the user for correction before anything is saved.
 */

import { collectCoworkerNotes } from "./coworkers";
import { splitPhoneCell } from "@/lib/phone";
import type { ImportRowInput } from "./types";

export const LEAD_FIELDS = [
  "fullName",
  "firstName",
  "lastName",
  "company",
  "email",
  "phonePrimary",
  "phoneSecondary",
  "address",
  "city",
  "state",
  "postalCode",
  "notes",
  "followUp",
] as const;

export type LeadField = (typeof LEAD_FIELDS)[number];

export const FIELD_LABELS: Record<LeadField, string> = {
  fullName: "Full Name",
  firstName: "First Name",
  lastName: "Last Name",
  company: "Company",
  email: "Email",
  phonePrimary: "Phone",
  phoneSecondary: "Alternate Phone",
  address: "Address",
  city: "City",
  state: "State",
  postalCode: "Postal Code",
  notes: "Notes",
  followUp: "Follow-up",
};

/** Aliases are matched after normalization, so "Phone #" == "phone". */
const ALIASES: Record<LeadField, string[]> = {
  fullName: [
    "name",
    "full name",
    "fullname",
    "customer name",
    "lead name",
    "contact",
    "contact name",
    "client name",
    "prospect",
    "prospect name",
    "owner name",
  ],
  firstName: ["first", "first name", "firstname", "fname", "given name"],
  lastName: ["last", "last name", "lastname", "lname", "surname", "family name"],
  phonePrimary: [
    "phone",
    "phone number",
    "phonenumber",
    "telephone",
    "mobile",
    "mobile phone",
    "cell",
    "cell phone",
    "cellphone",
    "primary phone",
    "contact number",
    "phone 1",
    "phone1",
    "tel",
    "number",
    "main phone",
    "work phone",
    "home phone",
  ],
  phoneSecondary: [
    "phone 2",
    "phone2",
    "alternate phone",
    "alt phone",
    "secondary phone",
    "other phone",
    "second phone",
    "phone number 2",
    "mobile 2",
  ],
  company: [
    "company",
    "business",
    "organization",
    "organisation",
    "company name",
    "business name",
    "employer",
    "account",
  ],
  email: ["email", "email address", "e mail", "e mail address", "emailaddress", "mail"],
  address: ["address", "street", "street address", "address 1", "address line 1", "mailing address"],
  city: ["city", "town", "locality"],
  state: ["state", "province", "region", "st"],
  postalCode: ["zip", "zip code", "zipcode", "postal", "postal code", "postcode"],
  notes: ["notes", "note", "comments", "comment", "description", "remarks", "details"],
  followUp: [
    "follow up",
    "followup",
    "follow up date",
    "follow up at",
    "follow up on",
    "callback",
    "call back",
    "callback date",
    "call back date",
    "next call",
    "next contact",
  ],
};

/** Lowercase, strip punctuation, collapse whitespace. */
export function normalizeHeader(header: string): string {
  return header
    .toLowerCase()
    .replace(/[_\-.#]/g, " ")
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export type ColumnMapping = Record<string, LeadField | "">;

/** Up to `limit` non-empty values from one column. */
function sampleColumn(
  rows: Record<string, unknown>[],
  header: string,
  limit = 50,
): string[] {
  const values: string[] = [];
  for (const row of rows) {
    const raw = row[header];
    if (raw === null || raw === undefined) continue;
    const value = String(raw).trim();
    if (value) values.push(value);
    if (values.length >= limit) break;
  }
  return values;
}

/**
 * Whether a column's values read like city names.
 *
 * Cities are words: no digits (that rules out a street or a postcode) and more
 * than two characters (that rules out a state abbreviation). Most of the column
 * has to qualify, so one stray value does not decide it.
 */
function looksLikeCity(values: string[]): boolean {
  if (values.length === 0) return false;
  const plausible = values.filter(
    (value) => !/\d/.test(value) && value.length >= 3 && value.length <= 40,
  );
  return plausible.length / values.length >= 0.8;
}

/**
 * The city column in a sheet that never labelled it.
 *
 * Exports routinely ship the address block with a blank header over the city,
 * which no amount of alias matching can find. It is reliably beside the
 * postcode though, so search outward from there — left first, since
 * "City, State, Zip" is the usual order — and confirm against the values so a
 * street or a state column is not claimed by position alone.
 */
function inferCityColumn(
  headers: string[],
  mapping: ColumnMapping,
  rows: Record<string, unknown>[],
): string | null {
  const postcode = headers.findIndex((header) => mapping[header] === "postalCode");
  if (postcode === -1) return null;

  const search = [postcode - 1, postcode - 2, postcode + 1, postcode + 2];
  for (const index of search) {
    if (index < 0 || index >= headers.length) continue;
    const header = headers[index];
    // Anything a header already claimed is not up for grabs.
    if (mapping[header]) continue;
    if (looksLikeCity(sampleColumn(rows, header))) return header;
  }
  return null;
}

/**
 * Best-effort mapping from spreadsheet headers to lead fields.
 *
 * Each field is claimed at most once — the highest-confidence header wins, so
 * a sheet with both "Phone" and "Cell" maps them to primary and (via fallback)
 * leaves the other unmapped rather than fighting over the same field.
 *
 * Passing `rows` additionally lets an unlabelled city column be recovered from
 * its position and contents; without them, detection is headers-only.
 */
export function detectMapping(
  headers: string[],
  rows?: Record<string, unknown>[],
): ColumnMapping {
  const mapping: ColumnMapping = {};
  const claimed = new Set<LeadField>();

  type Candidate = { header: string; field: LeadField; score: number };
  const candidates: Candidate[] = [];

  for (const header of headers) {
    const norm = normalizeHeader(header);
    if (!norm) continue;

    for (const field of LEAD_FIELDS) {
      const aliases = ALIASES[field];
      const exactIndex = aliases.indexOf(norm);
      if (exactIndex >= 0) {
        // Earlier aliases are the more canonical spellings.
        candidates.push({ header, field, score: 100 - exactIndex });
        continue;
      }
      // Fuzzy: one contains the other. Both sides must be at least 4 characters,
      // so a two-letter header like "ST" cannot substring-match its way into
      // "customer name" — it only ever matches its exact alias.
      if (norm.length < 4) continue;
      const fuzzy = aliases.find(
        (alias) => alias.length >= 4 && (norm.includes(alias) || alias.includes(norm)),
      );
      if (fuzzy) {
        // Symmetric overlap ratio, so the score is bounded no matter which side
        // is longer. Prefix matches win ties: "e-mail address" is an email
        // column, not an address column.
        const overlap = Math.min(norm.length, fuzzy.length) / Math.max(norm.length, fuzzy.length);
        const prefixBonus = norm.startsWith(fuzzy) ? 10 : 0;
        candidates.push({ header, field, score: 40 + Math.round(20 * overlap) + prefixBonus });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  const usedHeaders = new Set<string>();
  for (const candidate of candidates) {
    if (claimed.has(candidate.field) || usedHeaders.has(candidate.header)) continue;
    mapping[candidate.header] = candidate.field;
    claimed.add(candidate.field);
    usedHeaders.add(candidate.header);
  }

  // Headers alone cannot find a column that was never labelled.
  if (!claimed.has("city") && rows && rows.length > 0) {
    const inferred = inferCityColumn(headers, mapping, rows);
    if (inferred) {
      mapping[inferred] = "city";
      claimed.add("city");
      usedHeaders.add(inferred);
    }
  }

  for (const header of headers) {
    if (!(header in mapping)) mapping[header] = "";
  }

  return mapping;
}

/** Split "John Smith" / "Smith, John" into parts when only a full name exists. */
export function splitFullName(fullName: string): { firstName: string; lastName: string } {
  const value = fullName.trim().replace(/\s+/g, " ");
  if (!value) return { firstName: "", lastName: "" };

  if (value.includes(",")) {
    const [last, first] = value.split(",", 2);
    return { firstName: (first ?? "").trim(), lastName: (last ?? "").trim() };
  }

  const parts = value.split(" ");
  if (parts.length === 1) return { firstName: parts[0], lastName: "" };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}

export function composeFullName(first: string, last: string, existing?: string): string {
  const existingTrimmed = existing?.trim();
  if (existingTrimmed) return existingTrimmed;
  return [first.trim(), last.trim()].filter(Boolean).join(" ");
}

/** Apply a user-confirmed mapping to raw sheet rows. */
export function applyMapping(
  rows: Record<string, unknown>[],
  mapping: ColumnMapping,
): ImportRowInput[] {
  // Headers the mapping has claimed; anything left over may be a colleague's
  // column rather than junk.
  const claimed = new Set(
    Object.entries(mapping)
      .filter(([, field]) => Boolean(field))
      .map(([header]) => header),
  );

  return rows.map((row) => {
    const out = Object.fromEntries(LEAD_FIELDS.map((f) => [f, ""])) as unknown as ImportRowInput;

    for (const [header, field] of Object.entries(mapping)) {
      if (!field) continue;
      const raw = row[header];
      if (raw === null || raw === undefined) continue;
      const value = String(raw).trim();
      if (!value) continue;
      // Two headers mapped to one field (rare, but possible after manual edits)
      // are joined rather than silently dropped.
      out[field] = out[field] ? `${out[field]} ${value}`.trim() : value;
    }

    // Two numbers in one cell: the first is the number, the second the
    // alternate when there is no alternate column of its own.
    const phones = splitPhoneCell(out.phonePrimary);
    if (phones.length > 1) {
      out.phonePrimary = phones[0];
      if (!out.phoneSecondary) out.phoneSecondary = phones[1];
    }

    // "Wilmington, NC" in the city column, with no state of its own.
    const cityState = /^(.*\S)\s*,\s*([A-Za-z]{2})$/.exec(out.city);
    if (cityState && !out.state) {
      out.city = cityState[1];
      out.state = cityState[2].toUpperCase();
    }

    if (!out.fullName && (out.firstName || out.lastName)) {
      out.fullName = composeFullName(out.firstName, out.lastName);
    } else if (out.fullName && !out.firstName && !out.lastName) {
      const { firstName, lastName } = splitFullName(out.fullName);
      out.firstName = firstName;
      out.lastName = lastName;
    }

    const coworkerNotes = collectCoworkerNotes(row, claimed);
    if (Object.keys(coworkerNotes).length > 0) out.coworkerNotes = coworkerNotes;

    return out;
  });
}
