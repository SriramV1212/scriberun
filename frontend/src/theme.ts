import { useEffect, useState } from "react";

export type Theme = "light" | "dark";

const KEY = "scriberun:theme";

function stored(): Theme | null {
  try {
    const value = window.localStorage.getItem(KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null; // storage can be unavailable (private mode, blocked)
  }
}

/** The reader's saved choice, else what their system prefers, else dark. */
export function initialTheme(): Theme {
  const saved = stored();
  if (saved) return saved;
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
}

/** Current theme and a setter that remembers the choice on this machine only. */
export function useTheme(): [Theme, (theme: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  useEffect(() => applyTheme(theme), [theme]);
  const choose = (next: Theme) => {
    setTheme(next);
    try {
      window.localStorage.setItem(KEY, next);
    } catch {
      // The choice still applies for this visit.
    }
  };
  return [theme, choose];
}
