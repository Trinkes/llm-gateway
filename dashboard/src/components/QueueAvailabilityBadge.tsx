// [fork] W31: marks a saved queue that no call can use right now.
import type { QueueAvailability } from "../lib/queues";
import { Badge } from "./ui";

export function QueueAvailabilityBadge({
  availability,
}: {
  availability: QueueAvailability;
}) {
  if (availability === "not-allowed") {
    return (
      <Badge tone="red" title="This organization may not use this binding">
        Not allowed
      </Badge>
    );
  }
  if (availability === "not-connected") {
    return (
      <Badge tone="amber" title="No provider uses this binding">
        Not connected
      </Badge>
    );
  }
  return null;
}
