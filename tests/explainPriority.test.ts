import { describe, expect, it } from "vitest";
import { explainPriority } from "@/lib/dialing/explainPriority";
import { scoreLead } from "@/lib/dialing/priority";

const attempt = { number: 1, max: 3 };
const text = (lines: { label: string; text: string }[], label: string) =>
  lines.find((line) => line.label === label)?.text;

describe("explainPriority", () => {
  it("reads a never-called lead plainly", () => {
    const lines = explainPriority(scoreLead({}), attempt);
    expect(text(lines, "Last result")).toBe("Not called yet");
    expect(text(lines, "Why")).toMatch(/first call/);
    expect(text(lines, "Attempts")).toBe("This is call 1 of 3");
  });

  it("says where the last result came from", () => {
    const lines = explainPriority(scoreLead({ notes: "na" }), attempt);
    expect(text(lines, "Last result")).toMatch(/\(team notes\)$/);
    expect(text(lines, "Pickup chance")).toMatch(/^\d+%/);
  });

  it("explains a lead that is left out of the list", () => {
    const lines = explainPriority(scoreLead({ notes: "dnc" }), attempt);
    expect(text(lines, "Pickup chance")).toBe("Won't be called");
    expect(text(lines, "Why")).toMatch(/left out of the list/);
  });

  it("lists notes it could not read", () => {
    const lines = explainPriority(scoreLead({ notes: "purple elephant" }), attempt);
    expect(text(lines, "Notes not understood")).toMatch(/"purple elephant"/);
  });

  it("never uses the statistics jargon", () => {
    for (const notes of [undefined, "na", "busy", "vm", "dnc", "purple elephant"]) {
      const all = explainPriority(scoreLead({ notes }), attempt)
        .map((line) => line.text)
        .join(" ");
      expect(all).not.toMatch(/smoothed|pts|exploration|credible|rank rate/i);
    }
  });
});
