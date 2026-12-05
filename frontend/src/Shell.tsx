/**
 * The frame around every page: a persistent sidebar (brand, navigation, and at the bottom the
 * theme switch) beside the page content, with the keyboard shortcuts in the content's top-right
 * corner. A run page adds its three views to the sidebar through `SidebarSlot`, so the sidebar
 * itself never remounts.
 */
import { createContext, useRef, useState, type ReactNode } from "react";
import { useHotkeys } from "./hooks";
import { navigate, useLinkHandler } from "./route";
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

function Shortcuts({ onClose }: { onClose: () => void }) {
  return (
    <div className="shortcuts" role="dialog" aria-label="Keyboard shortcuts">
      <dl>
        <div>
          <dt>
            <Kbd>1</Kbd> <Kbd>2</Kbd> <Kbd>3</Kbd>
          </dt>
          <dd>Overview, Review, Files</dd>
        </div>
        <div>
          <dt>
            <Kbd>j</Kbd> <Kbd>k</Kbd>
          </dt>
          <dd>Next and previous file or operation</dd>
        </div>
        <div>
          <dt>
            <Kbd>r</Kbd>
          </dt>
          <dd>Next file to review first</dd>
        </div>
        <div>
          <dt>
            <Kbd>n</Kbd>
          </dt>
          <dd>Show the next explained change in the diff</dd>
        </div>
        <div>
          <dt>
            <Kbd>s</Kbd>
          </dt>
          <dd>Side-by-side or inline diff</dd>
        </div>
        <div>
          <dt>
            <Kbd>/</Kbd>
          </dt>
          <dd>Filter files</dd>
        </div>
        <div>
          <dt>
            <Kbd>?</Kbd>
          </dt>
          <dd>Show or hide this list</dd>
        </div>
        <div>
          <dt>
            <Kbd>Esc</Kbd>
          </dt>
          <dd>Clear the selection in a flow</dd>
        </div>
        <div>
          <dt>
            <Kbd>←</Kbd> <Kbd>→</Kbd>
          </dt>
          <dd>Previous and next step in a flow</dd>
        </div>
      </dl>
      <button type="button" className="link-button" onClick={onClose}>
        Close
      </button>
    </div>
  );
}

export function Shell({ onRunList, children }: { onRunList: boolean; children: ReactNode }) {
  const mainRef = useRef<HTMLElement>(null);
  const onLink = useLinkHandler();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [help, setHelp] = useState(false);
  const [theme, setTheme] = useTheme();
  useHotkeys({
    "?": () => setHelp((value) => !value),
    Escape: () => setHelp(false),
  });

  return (
    <div className="app">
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
        <nav className="sidenav" aria-label="Primary">
          <a className="sidenav__item" href="#" aria-current={onRunList ? "page" : undefined} onClick={onLink}>
            All runs
          </a>
        </nav>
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
          {help && <Shortcuts onClose={() => setHelp(false)} />}
        </div>
        <SidebarSlot.Provider value={slot}>{children}</SidebarSlot.Provider>
      </main>
    </div>
  );
}
