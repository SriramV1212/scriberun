/**
 * The frame around every page: a persistent sidebar (brand, navigation, and at the bottom the
 * theme switch) beside the page content, with the keyboard shortcuts in the content's top-right
 * corner. A run page adds its two views to the sidebar through `SidebarSlot`, so the sidebar
 * itself never remounts.
 */
import { createContext, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useHotkeys, useMediaQuery } from "./hooks";
import { navigate, useLinkHandler } from "./route";
import { useRunSource } from "./source";
import { useTheme, type Theme } from "./theme";
import { Kbd } from "./ui";

/** Where a page may place extra sidebar navigation (see `createPortal` in RunPage). */
export const SidebarSlot = createContext<HTMLElement | null>(null);

/** Icons are drawn here in one stroke weight, so they follow the text colour in both themes. */
function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

const KeyboardIcon = () => (
  <Icon>
    <rect x="1.5" y="3.5" width="13" height="9" rx="1.5" />
    <path d="M4 6.5h.01M6.5 6.5h.01M9 6.5h.01M11.5 6.5h.01M4.5 9.5h7" />
  </Icon>
);

const SunIcon = () => (
  <Icon>
    <circle cx="8" cy="8" r="2.75" />
    <path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.06 1.06M11.54 11.54l1.06 1.06M3.4 12.6l1.06-1.06M11.54 4.46l1.06-1.06" />
  </Icon>
);

const MoonIcon = () => (
  <Icon>
    <path d="M13.5 9.6A5.75 5.75 0 0 1 6.4 2.5a5.75 5.75 0 1 0 7.1 7.1Z" />
  </Icon>
);

const THEMES: { id: Theme; label: string; icon: () => ReactNode }[] = [
  { id: "light", label: "Light", icon: SunIcon },
  { id: "dark", label: "Dark", icon: MoonIcon },
];

/** Keys and what they do; each page lists only the keys that work on it. */
const LIST_KEYS: [string[], string][] = [
  [["j", "k"], "Next and previous run"],
  [["/"], "Search runs"],
  [["?"], "Show or hide this list"],
];
const RUN_KEYS: [string[], string][] = [
  [["1", "2"], "Overview, Files"],
  [["d"], "Run details"],
  [["←", "→"], "Previous and next file"],
  [["e"], "Show or hide the file's explanation"],
  [["n"], "Show the next explained change in the diff"],
  [["s"], "Side-by-side or inline diff"],
  [["/"], "Filter files"],
  [["?"], "Show or hide this list"],
];

function Shortcuts({ onRunList, onClose }: { onRunList: boolean; onClose: () => void }) {
  return (
    <div className="shortcuts" role="dialog" aria-label="Keyboard shortcuts">
      <dl>
        {(onRunList ? LIST_KEYS : RUN_KEYS).map(([keys, what]) => (
          <div key={what}>
            <dt>
              {keys.map((key, i) => (
                <span key={key}>
                  {i > 0 && " "}
                  <Kbd>{key}</Kbd>
                </span>
              ))}
            </dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
      <button type="button" className="link-button" onClick={onClose}>
        Close
      </button>
    </div>
  );
}

const SIDEBAR_KEY = "scriberun:sidebar-width";
const SIDEBAR_MIN = 236;
const SIDEBAR_MAX = 560;
const SIDEBAR_DEFAULT = 288;

const clampWidth = (width: number) => Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width)));

function storedWidth(): number | null {
  try {
    const value = Number(window.localStorage.getItem(SIDEBAR_KEY));
    return value ? clampWidth(value) : null;
  } catch {
    return null;
  }
}

/**
 * The sidebar's width, which the reader can drag (or set with the arrow keys) on wide screens so
 * long file names fit. Remembered in this browser; a double click restores the default.
 */
function useSidebarWidth() {
  const [width, setWidthState] = useState<number | null>(storedWidth);
  const setWidth = (next: number | null) => {
    setWidthState(next);
    try {
      if (next === null) window.localStorage.removeItem(SIDEBAR_KEY);
      else window.localStorage.setItem(SIDEBAR_KEY, String(next));
    } catch {
      // Without storage the width lasts until the page is reloaded.
    }
  };
  return [width, setWidth] as const;
}

function SidebarResizer({ width, onWidth }: { width: number; onWidth: (width: number | null) => void }) {
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture?.(event.pointerId);
    document.body.classList.add("is-resizing");
    const move = (e: globalThis.PointerEvent) => onWidth(clampWidth(e.clientX));
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      document.body.classList.remove("is-resizing");
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 16;
    const next =
      event.key === "ArrowLeft"
        ? width - step
        : event.key === "ArrowRight"
          ? width + step
          : event.key === "Home"
            ? SIDEBAR_MIN
            : event.key === "End"
              ? SIDEBAR_MAX
              : null;
    if (next === null) return;
    event.preventDefault();
    onWidth(clampWidth(next));
  };
  return (
    <div
      className="sidebar__resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={SIDEBAR_MAX}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => onWidth(null)}
    />
  );
}

export function Shell({ onRunList, children }: { onRunList: boolean; children: ReactNode }) {
  const mainRef = useRef<HTMLElement>(null);
  const onLink = useLinkHandler();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [help, setHelp] = useState(false);
  const [theme, setTheme] = useTheme();
  const [width, setWidth] = useSidebarWidth();
  const offline = useRunSource().kind === "offline";
  // Below this the sidebar has its own fixed widths, or becomes a bar across the top.
  const resizable = useMediaQuery("(min-width: 1081px)");
  useHotkeys({
    "?": () => setHelp((value) => !value),
    Escape: () => setHelp(false),
  });

  return (
    <div className="app" style={resizable && width ? ({ "--sidebar-w": `${width}px` } as React.CSSProperties) : undefined}>
      {/* A real "#main" href would change the hash route, so move focus in script instead. */}
      <a
        className="skip-link"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          mainRef.current?.focus();
        }}
      >
        Skip to content
      </a>
      <header className="sidebar">
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            navigate("");
          }}
        >
          <span className="brand__mark" aria-hidden="true" />
          ScribeRun
        </a>
        {/* A saved copy holds one run: there is no list to go back to. */}
        {!offline && (
          <nav className="sidenav" aria-label="Primary">
            <a className="sidenav__item" href="#/" aria-current={onRunList ? "page" : undefined} onClick={onLink}>
              Runs
            </a>
          </nav>
        )}
        <div className="sidebar__slot" ref={setSlot} />
        <div className="sidebar__foot">
          <div className="segmented theme-switch" role="group" aria-label="Theme">
            {THEMES.map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={theme === option.id}
                onClick={() => setTheme(option.id)}
              >
                <option.icon />
                {option.label}
              </button>
            ))}
          </div>
        </div>
        {resizable && <SidebarResizer width={width ?? SIDEBAR_DEFAULT} onWidth={setWidth} />}
      </header>
      <main id="main" ref={mainRef} tabIndex={-1} className="main">
        <div className="main__tools">
          <button
            type="button"
            className="main__shortcuts"
            aria-label="Keyboard shortcuts"
            aria-keyshortcuts="?"
            title="Keyboard shortcuts (?)"
            aria-expanded={help}
            onClick={() => setHelp((value) => !value)}
          >
            <KeyboardIcon />
            <span className="main__shortcuts-label">Shortcuts</span>
            <Kbd>?</Kbd>
          </button>
          {help && <Shortcuts onRunList={onRunList} onClose={() => setHelp(false)} />}
        </div>
        <SidebarSlot.Provider value={slot}>{children}</SidebarSlot.Provider>
      </main>
    </div>
  );
}
