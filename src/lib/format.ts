/** Display helpers shared across the UI. Pure functions, no dependencies. */

/** 214 -> "03:34". Used by the live call timer and call history. */
export function formatDuration(seconds: number | null | undefined): string {
  if (!seconds || seconds < 0) return "0:00";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${minutes}:${pad(secs)}`;
}

/** Zero-padded mm:ss for the big in-call readout. */
export function formatTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatDateTime(seconds: number | null | undefined): string {
  if (!seconds) return "";
  return new Date(seconds * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function formatDate(seconds: number | null | undefined): string {
  if (!seconds) return "";
  return new Date(seconds * 1000).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function formatRelative(seconds: number | null | undefined): string {
  if (!seconds) return "Never";
  const diff = Math.floor(Date.now() / 1000) - seconds;
  const future = diff < 0;
  const abs = Math.abs(diff);

  const units: [number, string][] = [
    [60, "second"],
    [3600, "minute"],
    [86400, "hour"],
    [604800, "day"],
  ];

  if (abs < 45) return future ? "in a moment" : "just now";
  for (let i = 0; i < units.length; i++) {
    const [limit, name] = units[i];
    if (abs < limit) {
      const divisor = i === 0 ? 1 : units[i - 1][0];
      const value = Math.round(abs / divisor);
      const label = `${value} ${name}${value === 1 ? "" : "s"}`;
      return future ? `in ${label}` : `${label} ago`;
    }
  }
  return formatDate(seconds);
}

/** Turn a datetime-local input value into unix seconds, and back. */
export function toUnixSeconds(localValue: string): number | null {
  if (!localValue) return null;
  const ms = new Date(localValue).getTime();
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

export function toDateTimeLocal(seconds: number | null | undefined): string {
  if (!seconds) return "";
  const date = new Date(seconds * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function initials(name: string | null | undefined): string {
  if (!name?.trim()) return "?";
  const parts = name.trim().split(/\s+/);
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

export function pluralize(count: number, singular: string, plural?: string): string {
  return `${count.toLocaleString()} ${count === 1 ? singular : (plural ?? `${singular}s`)}`;
}

export function titleCase(value: string): string {
  return value.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

type AddressParts = {
  address?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
};

/**
 * A postal address as the lines it is written on: the street, then the city,
 * state and postcode beneath it. Missing parts are skipped, so a lead with only
 * a city yields a single line rather than stray punctuation.
 */
export function addressLines(parts: AddressParts): string[] {
  const street = parts.address?.trim();
  const locality = [parts.city?.trim(), parts.state?.trim()].filter(Boolean).join(", ");
  const withPostcode = [locality, parts.postalCode?.trim()].filter(Boolean).join(" ");
  return [street, withPostcode].filter((line): line is string => Boolean(line));
}

/**
 * The same address on one line, for a maps query or anywhere a single string is
 * needed. The middle dot keeps street and locality reading apart.
 */
export function formatAddress(parts: AddressParts): string {
  return addressLines(parts).join(" · ");
}
