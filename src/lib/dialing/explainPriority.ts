import type { PickupState } from "./model";
import type { LeadPriority } from "./priority";

/**
 * The lead's priority in everyday words, for the dialer's details panel.
 *
 * `LeadPriority.reason` and its factors show the full statistical working
 * (smoothed rates, percentage points, sample sizes). That stays the record of
 * how the queue decided; this is the same facts said plainly, from the same
 * numbers, so the two can't disagree.
 */

export type PriorityLine = { label: string; text: string };

/** How the last result reads in a sentence: "Leads whose last call was ___". */
const LAST_CALL: Record<Exclude<PickupState, "fresh">, string> = {
  busy: "busy",
  voicemail: "a voicemail",
  no_answer: "no answer",
  hung_up: "a hang-up",
};

const SOURCE: Record<LeadPriority["currentOutcome"]["source"], string> = {
  call: " (your call)",
  comment: " (team notes)",
  none: "",
};

function pct(value: number): string {
  return `${Math.round(value)}%`;
}

/** "better than average", "about average" or "lower than average", with the average. */
function versusAverage(score: number, average: number): string {
  if (average <= 0) return "";
  const ratio = score / average;
  const word = ratio >= 1.1 ? "better than" : ratio <= 0.9 ? "lower than" : "about";
  return ` · ${word} average (${pct(average)})`;
}

export function explainPriority(
  priority: LeadPriority,
  attempt: { number: number; max: number },
): PriorityLine[] {
  const lines: PriorityLine[] = [];
  const outcome = priority.currentOutcome;

  lines.push({
    label: "Last result",
    text: outcome.source === "none" ? "Not called yet" : `${outcome.label}${SOURCE[outcome.source]}`,
  });

  if (priority.excluded) {
    lines.push({ label: "Pickup chance", text: "Won't be called" });
    lines.push({
      label: "Why",
      text: `The notes say "${priority.excluded.note}", which means ${priority.excluded.label.toLowerCase()}. Leads like this are left out of the list.`,
    });
  } else {
    const estimate = priority.estimate;
    const average = estimate ? estimate.base * 100 : 0;
    lines.push({ label: "Pickup chance", text: `${pct(priority.score)}${versusAverage(priority.score, average)}` });

    let why: string;
    if (priority.state === "fresh") {
      why = "There's no earlier call result, so it's treated like a first call.";
    } else if (estimate && !estimate.credible) {
      why = `Its last call was ${LAST_CALL[priority.state]}. There aren't enough calls like that yet to tell, so it uses the average.`;
    } else {
      why = `Leads whose last call was ${LAST_CALL[priority.state]} pick up about ${pct(priority.score)} of the time.`;
    }
    if (priority.exploration) {
      why += " It was moved up early to test whether leads like this do better than expected.";
    }
    lines.push({ label: "Why", text: why });
  }

  lines.push({ label: "Attempts", text: `This is call ${attempt.number} of ${attempt.max}` });

  const unread = [...new Set(priority.signals.filter((s) => s.kind === "unknown").map((s) => s.raw))];
  if (unread.length > 0) {
    lines.push({
      label: "Notes not understood",
      text: `${unread.map((raw) => `"${raw}"`).join(", ")} · these don't affect the ranking`,
    });
  }

  return lines;
}
