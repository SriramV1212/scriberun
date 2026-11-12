import { useRef } from "react";
import { useHashRunId } from "./hooks";
import RunList from "./RunList";
import RunPage from "./RunPage";

export default function App() {
  const [runId, setRunId] = useHashRunId();
  const mainRef = useRef<HTMLElement>(null);

  return (
    <>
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
      <header className="app-header">
        <div className="container app-header__inner">
          <a
            className="brand"
            href="#"
            onClick={(e) => {
              e.preventDefault();
              setRunId(null);
            }}
          >
            <span className="brand__mark" aria-hidden="true" />
            ScribeRun
          </a>
          <p className="app-header__tagline">
            Understand what your coding agent built, how it works, and why.
          </p>
        </div>
      </header>
      <main id="main" ref={mainRef} tabIndex={-1} className="container main">
        {runId ? <RunPage id={runId} /> : <RunList onSelect={setRunId} />}
      </main>
    </>
  );
}
