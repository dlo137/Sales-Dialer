import { useFocusEffect } from "expo-router";
import { addDatabaseChangeListener } from "expo-sqlite";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Runs a synchronous database read and keeps it fresh.
 *
 * expo-sqlite is synchronous, so a "query" here is just a function call. This
 * re-runs it when the screen regains focus and whenever any table changes, which
 * is what keeps the queue, statistics and lists in agreement across screens
 * without any global store.
 *
 * Drizzle's own `useLiveQuery` only accepts a single select builder; most reads
 * in this app combine several queries, so they route through here instead.
 */
export function useQuery<T>(run: () => T, deps: unknown[] = []): { data: T; refresh: () => void } {
  const runRef = useRef(run);
  runRef.current = run;

  const [data, setData] = useState<T>(() => run());

  const refresh = useCallback(() => {
    setData(runRef.current());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  // Any write anywhere invalidates every screen's data. Reads are local and
  // cheap, so a coalesced re-run is simpler and safer than tracking tables.
  useEffect(() => {
    let frame: ReturnType<typeof setTimeout> | null = null;
    const sub = addDatabaseChangeListener(() => {
      if (frame) clearTimeout(frame);
      frame = setTimeout(refresh, 40);
    });
    return () => {
      if (frame) clearTimeout(frame);
      sub.remove();
    };
  }, [refresh]);

  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh]),
  );

  return { data, refresh };
}
