import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";

/**
 * How many times the current screen has gained focus. Feeding it to
 * FadeIn's `replayKey` replays the entrance each time a tab is opened.
 */
export function useFocusCount(): number {
  const [count, setCount] = useState(0);
  useFocusEffect(
    useCallback(() => {
      setCount((n) => n + 1);
    }, []),
  );
  return count;
}
