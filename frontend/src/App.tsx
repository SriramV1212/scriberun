import { useRoute } from "./route";
import RunList from "./RunList";
import RunPage from "./RunPage";
import { Shell } from "./Shell";
import { useRunSource } from "./source";

export default function App() {
  const source = useRunSource();
  const hashRoute = useRoute();
  // A saved copy holds one run, so that run is shown whatever the address says; an address that
  // names no run (the page opened directly) is its overview.
  const route =
    source.kind === "offline"
      ? { ...hashRoute, runId: source.runId, ...(hashRoute.runId ? {} : { view: "overview" as const, params: {} }) }
      : hashRoute;
  return (
    <Shell onRunList={!route.runId}>
      {route.runId ? (
        <RunPage id={route.runId} route={route} />
      ) : (
        <RunList params={route.params} />
      )}
    </Shell>
  );
}
