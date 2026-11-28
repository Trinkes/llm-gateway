// [fork] W22: the Live page's "Busy by model" card (live and stored ranges).
import type { ModelActivity } from "../lib/api";
import { LiveModelsChart } from "./LiveModelsChart";
import { Card, EmptyState } from "./ui";

export function LiveBusyCard({
  models,
  domain,
}: {
  models: ModelActivity[];
  /** [from, to] in ms. */
  domain: [number, number];
}) {
  return (
    <Card
      title="Busy by model"
      subtitle="Requests running at once · from finished requests"
    >
      {models.length === 0 ? (
        <EmptyState title="No local providers" />
      ) : (
        <LiveModelsChart models={models} domain={domain} />
      )}
    </Card>
  );
}
