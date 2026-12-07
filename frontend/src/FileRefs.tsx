/**
 * Links from the Overview into Files: plain text, no frames. A file is named by its file name (the
 * whole path is in the tooltip).
 */
import { runHref, useLinkHandler } from "./route";

const nameOf = (path: string) => path.split("/").pop() ?? path;

/** Files as short links. A file this run did not change (for example one changed before an interruption) says so. */
export function FileLinks({ runId, paths, label, changed }: { runId: string; paths: string[]; label: string; changed: Set<string> | null }) {
  const onClick = useLinkHandler();
  if (paths.length === 0) return null;
  return (
    <ul className="file-links" aria-label={label}>
      {paths.map((path) => {
        const elsewhere = changed !== null && !changed.has(path);
        return (
          <li key={path}>
            <a
              className={`file-link${elsewhere ? " file-link--elsewhere" : ""}`}
              href={runHref(runId, "files", { file: path })}
              onClick={onClick}
              title={elsewhere ? `${path} (not changed in this run)` : path}
            >
              {nameOf(path)}
              {elsewhere && <span className="sr-only">, not changed in this run</span>}
            </a>
          </li>
        );
      })}
    </ul>
  );
}
