/**
 * The frame around every page: a persistent sidebar (brand, navigation, and at the bottom the
 * keyboard shortcuts and the theme switch) beside the page content. A run page adds its two
 * views to the sidebar through `SidebarSlot`, so the sidebar itself never remounts.
 */
import { createContext, useRef, useState, type ReactNode } from "react";
import { useHotkeys } from "./hooks";
import { navigate, useLinkHandler } from "./route";
import { useTheme, type Theme } from "./theme";
import { Kbd } from "./ui";

/** Where a page may place extra sidebar navigation (see `createPortal` in RunPage). */
export const SidebarSlot = createContext<HTMLElement | null>(null);

const THEMES: { id: Theme; label: string }[] = [
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

function Shortcuts({ onClose }: { onClose: () => void }) {
  return (
    <div className="shortcuts" role="dialog" aria-label="Keyboard shortcuts">
      <dl>
        <div>
          <dt>
            <Kbd>1</Kbd> <Kbd>2</Kbd>
          </dt>
          <dd>Overview, Changes</dd>
        </div>
        <div>
          <dt>
            <Kbd>j</Kbd> <Kbd>k</Kbd>
          </dt>
          <dd>Next and previous file</dd>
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
          {help && <Shortcuts onClose={() => setHelp(false)} />}
          <button
            type="button"
            className="sidenav__item sidenav__item--button"
            aria-expanded={help}
            onClick={() => setHelp((value) => !value)}
          >
            Keyboard shortcuts <Kbd>?</Kbd>
          </button>
          <div className="segmented" role="group" aria-label="Theme">
            {THEMES.map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={theme === option.id}
                onClick={() => setTheme(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </header>
      <main id="main" ref={mainRef} tabIndex={-1} className="main">
        <SidebarSlot.Provider value={slot}>{children}</SidebarSlot.Provider>
      </main>
    </div>
  );
}
