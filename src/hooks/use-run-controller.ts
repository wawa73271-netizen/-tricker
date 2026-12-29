import { useRef, useState } from "react";

/**
 * Owns Run/Pause/Stop state independently from market-data connectivity.
 * Refs provide synchronous guards for tick and purchase callbacks; React
 * state is used to render the current control status.
 */
export function useRunController() {
  const runningRef = useRef(false);
  const pausedRef = useRef(false);
  const [paused, setPaused] = useState(false);
  const [runActive, setRunActive] = useState(false);

  const setPurchaseControl = (nextPaused: boolean, nextRunning: boolean) => {
    pausedRef.current = nextPaused;
    runningRef.current = nextRunning;
    setPaused(nextPaused);
    setRunActive(nextRunning);
    window.dispatchEvent(new CustomEvent("tricker:purchase-control", {
      detail: {
        paused: nextPaused,
        running: nextRunning,
        purchasesAllowed: nextRunning && !nextPaused,
      },
    }));
  };

  return { runningRef, pausedRef, paused, runActive, setPurchaseControl };
}
