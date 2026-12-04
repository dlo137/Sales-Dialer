/**
 * One row of an import preview, after the user has edited it.
 *
 * Every field is a string because the preview table is editable text — parsing
 * and validation happen in analyze.ts, not here.
 */
export type ImportRowInput = {
  firstName: string;
  lastName: string;
  fullName: string;
  company: string;
  email: string;
  phonePrimary: string;
  phoneSecondary: string;
  address: string;
  city: string;
  state: string;
  postalCode: string;
  notes: string;
  /**
   * When to call back, as written in the sheet. Read into a date on save;
   * anything that is not a date is kept in the notes instead.
   */
  followUp?: string;
  /** Colleagues' own notes, keyed by their initials. Never edited here. */
  coworkerNotes?: Record<string, string>;
};

export const EMPTY_IMPORT_ROW: ImportRowInput = {
  firstName: "",
  lastName: "",
  fullName: "",
  company: "",
  email: "",
  phonePrimary: "",
  phoneSecondary: "",
  address: "",
  city: "",
  state: "",
  postalCode: "",
  notes: "",
};

export type DuplicateStrategy = "skip" | "import" | "update";
