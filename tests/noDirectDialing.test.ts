import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * No screen may dial the OS directly.
 *
 * The individual-lead and follow-up Call buttons each used to call
 * `Linking.openURL('tel:…')`. On a build with Twilio that meant the call left
 * the app anyway, counted no attempt, and left nothing in the history — while
 * the dialer beside it went through the provider. `tel:` belongs to the device
 * provider alone — which the user may now pick deliberately in settings,
 * making it all the more important that screens go through the provider
 * instead of dialing the OS behind its back.
 *
 * Enforced by reading the source, because the thing being prevented is a line
 * of code being written, not a behaviour at runtime.
 */

const SRC = path.resolve(process.cwd(), "src");

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const files = walk(SRC);

/** Code only — comments discuss `tel:` and must not trip the check. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("dialing goes through the provider", () => {
  it("has exactly one file that may open a tel: URL", () => {
    const offenders = files.filter((file) => {
      const code = stripComments(fs.readFileSync(file, "utf8"));
      return /tel:/.test(code);
    });

    expect(offenders.map((f) => path.relative(SRC, f).split(path.sep).join("/"))).toEqual([
      "lib/calling/device.ts",
    ]);
  });

  it("keeps tel: out of every screen", () => {
    const screens = files.filter((file) => file.includes(`${path.sep}app${path.sep}`));
    const offenders = screens.filter((file) => /tel:/.test(stripComments(fs.readFileSync(file, "utf8"))));

    expect(offenders).toEqual([]);
  });

  it("routes the individual lead Call button through startCall", () => {
    const source = fs.readFileSync(path.join(SRC, "app", "lead", "[id].tsx"), "utf8");
    expect(source).toContain("startCall(");
    expect(stripComments(source)).not.toContain("tel:");
  });

  it("routes the follow-ups Call button through startCall", () => {
    const source = fs.readFileSync(path.join(SRC, "app", "(tabs)", "follow-ups.tsx"), "utf8");
    expect(source).toContain("startCall(");
    expect(stripComments(source)).not.toContain("tel:");
  });

  it("routes the dialer through the same service", () => {
    const source = fs.readFileSync(path.join(SRC, "app", "dial", "[sessionId].tsx"), "utf8");
    expect(source).toContain("startCall(");
    expect(source).toContain("redialCall(");
    expect(stripComments(source)).not.toContain("tel:");
  });
});
