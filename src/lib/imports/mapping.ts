/**
 * Column detection for spreadsheet imports.
 *
 * Header text is normalized (lowercased, punctuation stripped) and matched
 * against per-field alias lists. Exact alias matches win over fuzzy ones, and
 * every guess is shown to the user for correction before anything is saved.
 */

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

/**
 * Best-effort mapping from spreadsheet headers to lead fields.
 *
 * Each field is claimed at most once — the highest-confidence header wins, so
 * a sheet with both "Phone" and "Cell" maps them to primary and (via fallback)
 * leaves the other unmapped rather than fighting over the same field.
 */
export function detectMapping(headers: string[]): ColumnMapping {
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
): Record<LeadField, string>[] {
  return rows.map((row) => {
    const out = Object.fromEntries(LEAD_FIELDS.map((f) => [f, ""])) as Record<LeadField, string>;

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

    if (!out.fullName && (out.firstName || out.lastName)) {
      out.fullName = composeFullName(out.firstName, out.lastName);
    } else if (out.fullName && !out.firstName && !out.lastName) {
      const { firstName, lastName } = splitFullName(out.fullName);
      out.firstName = firstName;
      out.lastName = lastName;
    }

    return out;
  });
}
