import { useEffect, useState } from "react";

/** Ticks so elapsed-time displays (e.g. kitchen ticket age) stay live without a re-fetch. */
export function useNow(intervalMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);

  return now;
}
