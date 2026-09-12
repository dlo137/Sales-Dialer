import { Module } from "node:module";
import { basename } from "node:path";

/**
 * Node stand-in for Metro's asset registry.
 *
 * `require`ing an mp3 is how the app names a bundled asset — Metro hands back
 * an opaque numeric handle. Node has no such loader and tries to parse the
 * file as source, so the ringback's own `require` threw and the player was
 * never built: every assertion about how that player is configured passed
 * vacuously, on a module that had quietly done nothing.
 *
 * Registering a loader for the extension is process-wide, which is what makes
 * it reach the `require` inside the module under test.
 */
type AssetLoader = (module: { exports: unknown }, filename: string) => void;

const extensions = (Module as unknown as { _extensions: Record<string, AssetLoader> })._extensions;

for (const extension of [".mp3", ".wav", ".m4a", ".png", ".jpg"]) {
  extensions[extension] = (module, filename) => {
    // Metro hands back an opaque handle; the file name stands in for one here,
    // so a test can tell which asset was loaded and in what order.
    module.exports = basename(filename);
  };
}
