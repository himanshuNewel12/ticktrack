import { useCallback, useRef } from "react";
import { useFocusEffect } from "expo-router";

/**
 * The "+" button lives in the tab bar, but what it adds depends on the screen:
 * a focused screen registers its own handler here (e.g. Calendar pre-fills the
 * selected day). When no screen has registered one, the tab bar falls back to
 * its own task composer.
 */
type Handler = () => void;

let current: Handler | null = null;

export function triggerTabAddAction(): boolean {
  if (!current) return false;
  current();
  return true;
}

/** Registers `handler` as the "+" action while the calling screen is focused. */
export function useTabAddAction(handler: Handler) {
  const latest = useRef(handler);
  latest.current = handler;

  useFocusEffect(
    useCallback(() => {
      const run: Handler = () => latest.current();
      current = run;
      return () => {
        if (current === run) current = null;
      };
    }, []),
  );
}
