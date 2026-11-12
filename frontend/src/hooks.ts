import { useEffect, useState } from "react";

const POLL_MS = 2000;
const RUN_HASH = /^#\/runs\/([0-9a-fA-F-]{36})$/;

/** Selected run id lives in the URL hash so a run page can be linked and survives reloads. */
export function useHashRunId(): [string | null, (id: string | null) => void] {
  const read = () => {
    const match = RUN_HASH.exec(window.location.hash);
    return match ? match[1] : null;
  };
  const [id, setId] = useState<string | null>(read);
  useEffect(() => {
    const onChange = () => setId(read());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  const set = (next: string | null) => {
    window.location.hash = next ? `#/runs/${next}` : "";
  };
  return [id, set];
}

/** Poll an async loader; keeps the last good value if a refresh fails. */
export function usePolling<T>(load: (signal: AbortSignal) => Promise<T>, key: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    const tick = async () => {
      try {
        setData(await load(controller.signal));
        setError(null);
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      }
      if (!controller.signal.aborted) timer = window.setTimeout(tick, POLL_MS);
    };
    setData(null);
    void tick();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [key]);
  return { data, error };
}

/** Keep the browser tab title in step with the page, so history and tabs are distinguishable. */
export function useDocumentTitle(title: string | null) {
  useEffect(() => {
    document.title = title ? `${title} · ScribeRun` : "ScribeRun";
  }, [title]);
}
