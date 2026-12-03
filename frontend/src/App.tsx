import { navigate, runHref, useRoute } from "./route";
import RunList from "./RunList";
import RunPage from "./RunPage";
import { Shell } from "./Shell";

export default function App() {
  const route = useRoute();
  return (
    <Shell onRunList={!route.runId}>
      {route.runId ? (
        <RunPage id={route.runId} route={route} />
      ) : (
        <RunList onSelect={(id) => navigate(runHref(id))} />
      )}
    </Shell>
  );
}
