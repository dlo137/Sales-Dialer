import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  beginCallDiagnostics,
  clearCallDiagnostics,
  formatCallDiagnostics,
  getCallDiagnostics,
  recordCallStep,
  subscribeToCallDiagnostics,
} from "@/lib/calling/diagnostics";

/**
 * The call diagnostics recorder.
 *
 * Its whole job is to say which stage a call died at, so the ordering, the
 * per-step gap, and the guarantee that nothing sensitive is kept are what
 * matter here.
 */

beforeEach(() => {
  clearCallDiagnostics();
});

describe("recording a call attempt", () => {
  it("keeps a step that arrives before an attempt formally begins", () => {
    // Dropping these is what left the panel empty: only the dialer started a
    // recording, so a call from anywhere else recorded nothing at all.
    recordCallStep("stray step");
    expect(getCallDiagnostics().map((s) => s.step)).toEqual(["stray step"]);
  });

  it("records steps in order once started", () => {
    beginCallDiagnostics("+14075550142");
    recordCallStep("token request started");
    recordCallStep("voice.connect returned", { state: "connecting" });

    const steps = getCallDiagnostics().map((s) => s.step);
    expect(steps).toEqual(["CALL entered", "token request started", "voice.connect returned"]);
  });

  it("keeps the detail it is given", () => {
    beginCallDiagnostics("+14075550142");
    recordCallStep("ConnectFailure", { code: 31005, message: "Connection declined" });

    expect(getCallDiagnostics().at(-1)?.detail).toEqual({
      code: 31005,
      message: "Connection declined",
    });
  });

  it("times each step from the one before it", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));

    beginCallDiagnostics("+14075550142");
    vi.setSystemTime(new Date("2026-01-01T00:00:02Z"));
    recordCallStep("token request succeeded");
    vi.setSystemTime(new Date("2026-01-01T00:00:03Z"));
    recordCallStep("voice.connect returned");

    const steps = getCallDiagnostics();
    expect(steps[1].delta).toBe(2000);
    expect(steps[2].delta).toBe(1000);
    // Cumulative, so the whole attempt's cost is readable too.
    expect(steps[2].at).toBe(3000);

    vi.useRealTimers();
  });

  it("starts clean for the next attempt", () => {
    beginCallDiagnostics("first");
    recordCallStep("token request started");
    beginCallDiagnostics("second");

    expect(getCallDiagnostics().map((s) => s.step)).toEqual(["CALL entered"]);
    expect(getCallDiagnostics()[0].detail).toEqual({ label: "second" });
  });

  it("keeps the end of a long attempt rather than the start", () => {
    beginCallDiagnostics("+14075550142");
    for (let i = 0; i < 200; i++) recordCallStep(`step ${i}`);

    const steps = getCallDiagnostics();
    expect(steps.length).toBeLessThanOrEqual(80);
    expect(steps.at(-1)?.step).toBe("step 199");
  });
});

describe("watching the log", () => {
  it("notifies a subscriber as steps arrive", () => {
    const seen: number[] = [];
    const unsubscribe = subscribeToCallDiagnostics((steps) => seen.push(steps.length));

    beginCallDiagnostics("+14075550142");
    recordCallStep("token request started");
    unsubscribe();
    recordCallStep("after unsubscribe");

    // Initial empty snapshot, then one per recorded step.
    expect(seen).toEqual([0, 1, 2]);
  });
});

describe("copying the log", () => {
  it("formats one line per step with its gap", () => {
    beginCallDiagnostics("+14075550142");
    recordCallStep("voice.connect returned", { state: "connecting" });

    const text = formatCallDiagnostics(getCallDiagnostics());
    expect(text.split("\n")).toHaveLength(2);
    expect(text).toContain("voice.connect returned");
    expect(text).toContain('{"state":"connecting"}');
  });

  it("says so when there is nothing to copy", () => {
    expect(formatCallDiagnostics([])).toBe("No call steps recorded.");
  });
});

describe("surviving a crash", () => {
  it("writes the log through so it can be read back after a restart", async () => {
    const { loadPersistedCallDiagnostics } = await import("@/lib/calling/diagnostics");

    beginCallDiagnostics("+14075550142");
    recordCallStep("token request succeeded", { length: 812 });
    recordCallStep("voice.connect starting");

    // Nothing "ends" the recording; a crashed call simply stops adding steps.
    const persisted = loadPersistedCallDiagnostics();
    expect(persisted.map((s) => s.step)).toEqual([
      "CALL entered",
      "token request succeeded",
      "voice.connect starting",
    ]);
  });

  it("keeps the detail through the round trip", async () => {
    const { loadPersistedCallDiagnostics } = await import("@/lib/calling/diagnostics");

    beginCallDiagnostics("+14075550142");
    recordCallStep("failure", { stage: "connect_failure", code: 31005, callSid: "CAxxx" });

    expect(loadPersistedCallDiagnostics().at(-1)?.detail).toEqual({
      stage: "connect_failure",
      code: 31005,
      callSid: "CAxxx",
    });
  });
});
