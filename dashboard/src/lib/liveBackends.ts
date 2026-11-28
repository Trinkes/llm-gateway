// [fork] W26: the rows of the Live page's "Backends" table: each backend's
// current status joined with what it served over the window.
import type { BackendStatus, ModelActivity } from "./api";

export interface BackendGroup {
  provider: string;
  /** Null for a stored range, or a provider that is no longer configured. */
  status: BackendStatus | null;
  /** One per request kind (an idle provider has one with a null kind). */
  activities: ModelActivity[];
}

/** One group per provider: backends in their order, then any other provider. */
export function backendGroups(
  backends: BackendStatus[],
  models: ModelActivity[],
): BackendGroup[] {
  const groups = new Map<string, BackendGroup>(
    backends.map((status) => [
      status.provider,
      { provider: status.provider, status, activities: [] },
    ]),
  );
  for (const m of models) {
    const group = groups.get(m.provider);
    if (group) group.activities.push(m);
    else
      groups.set(m.provider, {
        provider: m.provider,
        status: null,
        activities: [m],
      });
  }
  return [...groups.values()];
}
