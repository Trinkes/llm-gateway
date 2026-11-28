// [fork] W26: the Live page's one table of backends and their activity.
import type {
  BackendStatus,
  ModelActivity,
} from "../../../dashboard/src/lib/api";
import { backendGroups } from "../../../dashboard/src/lib/liveBackends";
import { describe, expect, it } from "vitest";

function backend(provider: string): BackendStatus {
  return {
    provider,
    binding: provider.toUpperCase(),
    health: "ok",
    checkedAt: null,
    activity: "idle",
    running: 0,
    queued: 0,
    longestMs: null,
    lastError: null,
  };
}

function activity(provider: string, kind: string | null): ModelActivity {
  return {
    provider,
    kind,
    unit: "tokens",
    label: kind ? `${provider} · ${kind}` : provider,
    busy: [],
    requests: 1,
    errors: 0,
    latencyAvgMs: null,
    tokensInput: 0,
    tokensOutput: 0,
    units: 0,
  };
}

const shape = (groups: ReturnType<typeof backendGroups>) =>
  groups.map((g) => [
    g.provider,
    g.status?.binding ?? null,
    g.activities.map((a) => a.kind),
  ]);

describe("backendGroups", () => {
  it("joins each backend with all its request kinds, in backend order", () => {
    const groups = backendGroups(
      [backend("image"), backend("llm")],
      [
        activity("llm", "chat"),
        activity("image", null),
        activity("llm", "embedding"),
      ],
    );
    expect(shape(groups)).toEqual([
      ["image", "IMAGE", [null]],
      ["llm", "LLM", ["chat", "embedding"]],
    ]);
  });

  it("keeps a backend without activity and activity without a backend", () => {
    const groups = backendGroups([backend("llm")], [activity("old", "chat")]);
    expect(shape(groups)).toEqual([
      ["llm", "LLM", []],
      ["old", null, ["chat"]],
    ]);
  });

  it("groups stored activity when there is no current status", () => {
    const groups = backendGroups(
      [],
      [activity("llm", "chat"), activity("llm", "embedding")],
    );
    expect(shape(groups)).toEqual([["llm", null, ["chat", "embedding"]]]);
  });
});
