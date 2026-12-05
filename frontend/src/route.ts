import { useCallback, useMemo, useSyncExternalStore } from "react";

/** The three views of a run. */
export const VIEWS = ["overview", "review", "files"] as const;
export type View = (typeof VIEWS)[number];

export interface Route {
  runId: string | null;
  view: View;
  /** In-view selection, e.g. `file`, or `op` with `node` or `step`. */
  params: Record<string, string>;
}

const RUN_HASH = /^#\/runs\/([0-9a-fA-F-]{36})(?:\/([a-z]+))?\/?(?:\?(.*))?$/;
const ROUTE_EVENT = "scriberun:route";

/**
 * Views that used to exist, and where their links lead now: Changes is now Files, a behavior
 * change is an operation in Review (its `change` parameter selects it), and test results are on
 * the overview.
 */
const FORMER_VIEWS: Record<string, View> = { changes: "files", behavior: "review", verification: "overview" };

/** `#/runs/<id>` (overview), `#/runs/<id>/<view>` and `#/runs/<id>/<view>?file=src/a.py`. */
export function parseHash(hash: string): Route {
  const match = RUN_HASH.exec(hash);
  if (!match) return { runId: null, view: "overview", params: {} };
  const name = match[2] ?? "";
  const view = (VIEWS as readonly string[]).includes(name) ? (name as View) : (FORMER_VIEWS[name] ?? "overview");
  const params: Record<string, string> = {};
  new URLSearchParams(match[3] ?? "").forEach((value, key) => {
    params[key] = value;
  });
  return { runId: match[1], view, params };
}

export function runHref(runId: string, view: View = "overview", params: Record<string, string | null | undefined> = {}): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) query.set(key, value);
  }
  const base = view === "overview" ? `#/runs/${runId}` : `#/runs/${runId}/${view}`;
  const text = query.toString();
  return text ? `${base}?${text}` : base;
}

function subscribe(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  window.addEventListener(ROUTE_EVENT, onChange);
  return () => {
    window.removeEventListener("hashchange", onChange);
    window.removeEventListener(ROUTE_EVENT, onChange);
  };
}

/**
 * Move to another hash route. `replace` keeps the browser history free of in-view selections
 * (choosing a file should not need one Back press per file).
 */
export function navigate(href: string, options: { replace?: boolean } = {}) {
  if (options.replace) {
    window.history.replaceState(null, "", href || window.location.pathname);
    window.dispatchEvent(new Event(ROUTE_EVENT));
  } else {
    window.location.hash = href;
  }
}

/** The route lives in the URL hash, so every view and selection can be linked and reloaded. */
export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  return useMemo(() => parseHash(hash), [hash]);
}

/** A click handler for hash links that keeps modified clicks (new tab, etc.) working. */
export function useLinkHandler() {
  return useCallback((event: React.MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const href = event.currentTarget.getAttribute("href");
    if (!href?.startsWith("#")) return;
    event.preventDefault();
    navigate(href);
  }, []);
}
