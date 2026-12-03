import { useEffect, useRef, useState } from "react";

const POLL_MS = 2000;

/**
 * Poll an async loader; keeps the last good value if a refresh fails.
 *
 * While `active` is false the loader runs once and polling stops (for runs that are no longer
 * live). Switching `active` off triggers one final load, so the last state is not missed.
 * Data is cleared only when `key` changes, not when `active` does. A refresh that returns the
 * same content keeps the previous object, so an idle page does not re-render every tick.
 */
export function usePolling<T>(
  load: (signal: AbortSignal) => Promise<T>,
  key: string,
  active = true,
) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setData(null);
    setError(null);
  }, [key]);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    let lastJson: string | undefined;
    const tick = async () => {
      try {
        const next = await load(controller.signal);
        const json = JSON.stringify(next);
        if (json !== lastJson) {
          lastJson = json;
          setData(next);
        }
        setError(null);
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      }
      if (active && !controller.signal.aborted) timer = window.setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [key, active]);
  return { data, error };
}

/** Keep the browser tab title in step with the page, so history and tabs are distinguishable. */
export function useDocumentTitle(title: string | null) {
  useEffect(() => {
    document.title = title ? `${title} · ScribeRun` : "ScribeRun";
  }, [title]);
}

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/**
 * Single-key shortcuts for the page (e.g. `{ j: next, k: previous }`). Ignored while typing in
 * a field and whenever a modifier is held, so browser and assistive shortcuts keep working.
 */
export function useHotkeys(handlers: Record<string, (event: KeyboardEvent) => void>) {
  const latest = useRef(handlers);
  latest.current = handlers;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
      const handler = latest.current[event.key];
      if (handler) handler(event);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** Whether a media query matches, following changes (false where matchMedia is unavailable). */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window.matchMedia === "function" && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const list = window.matchMedia(query);
    const onChange = () => setMatches(list.matches);
    onChange();
    list.addEventListener?.("change", onChange);
    return () => list.removeEventListener?.("change", onChange);
  }, [query]);
  return matches;
}
