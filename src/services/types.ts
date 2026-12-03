import type { LeadBucket } from "@/lib/dialing/buckets";
import type { Temperature } from "@/lib/dialing/outcomes";

/** Fields that can be edited on a lead. Phone values are re-normalized on save. */
export type LeadFieldsInput = {
  firstName?: string | null;
  lastName?: string | null;
  fullName?: string | null;
  company?: string | null;
  email?: string | null;
  phonePrimary?: string | null;
  phoneSecondary?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  notes?: string | null;
  temperature?: Temperature;
  status?: string;
  isDnc?: boolean;
  isArchived?: boolean;
  followUpAt?: number | null;
  followUpNote?: string | null;
};

export const LEAD_FILTERS = [
  "all",
  "uncalled",
  "called",
  "answered",
  "unanswered",
  "attempt_1",
  "attempt_2",
  "hot",
  "warm",
  "cold",
  "follow_up",
  /** Follow-ups due by the end of today, overdue ones included: the home screen's Callbacks. */
  "due_today",
  "completed",
  "dnc",
] as const;

export type LeadFilter = (typeof LEAD_FILTERS)[number];

export const LEAD_SORTS = [
  /** Estimated pickup chance, the order the dialer works in. */
  "pickup",
  "created",
  "name",
  "company",
  "status",
  "attempts",
  "temperature",
  "last_call",
] as const;

export type LeadSort = (typeof LEAD_SORTS)[number];

export type LeadQuery = {
  search?: string;
  /** Cities to show. Undefined or empty means every city. */
  cities?: string[];
  filter: LeadFilter;
  /** Only leads in this home-screen outcome bubble (see lib/dialing/buckets.ts). */
  bucket?: LeadBucket | null;
  sort: LeadSort;
  direction: "asc" | "desc";
  page: number;
  pageSize: number;
};

export const DEFAULT_LEAD_QUERY: LeadQuery = {
  search: "",
  filter: "all",
  // Best chance of a pickup first, so a list opens in the order it is dialed.
  sort: "pickup",
  direction: "desc",
  page: 1,
  pageSize: 50,
};

export const FILTER_LABELS: Record<LeadFilter, string> = {
  all: "All",
  uncalled: "Uncalled",
  called: "Called",
  answered: "Answered",
  unanswered: "Unanswered",
  attempt_1: "Attempt 1",
  attempt_2: "Attempt 2",
  hot: "Hot",
  warm: "Warm",
  cold: "Cold",
  follow_up: "Follow Up",
  due_today: "Due today",
  completed: "Completed",
  dnc: "DNC",
};
