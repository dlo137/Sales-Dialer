/**
 * A `useSyncExternalStore` snapshot for a store that keeps a version counter.
 *
 * The hooks must return what they read *through* the snapshot. Subscribing to
 * the version and then reading module state on the side looks reactive, but
 * the React Compiler sees calls with no reactive inputs and caches their
 * results on the first render, so the screen never changes. Rebuilding one
 * object per version gives React a new value exactly when the store changed.
 */
export function versionedSnapshot<T>(getVersion: () => number, compute: () => T): () => T {
  let cached: { version: number; value: T } | undefined;
  return () => {
    const version = getVersion();
    if (cached && cached.version === version) return cached.value;
    const value = compute();
    // Computing can bump the version itself (the free-call counter seeds
    // itself on first read): key on the version as it stands afterwards.
    cached = { version: getVersion(), value };
    return value;
  };
}
