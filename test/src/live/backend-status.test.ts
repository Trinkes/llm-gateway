// [fork] W24: one status line per backend on the Live page.
import { describe, expect, it } from "vitest";
import { backendStatuses } from "~/src/live/backend-status";
import type { InFlightEntry } from "~/src/live/in-flight";

const PROVIDERS = [
  { organizationId: "o", provider: "local-m5", binding: "HALOGEN" },
  { organizationId: "o", provider: "local-m5-image", binding: "SDCPP" },
  { organizationId: "o", provider: "local-m5-tts", binding: "TTS" },
];

function entry(over: Partial<InFlightEntry>): InFlightEntry {
  return {
    id: "x",
    provider: "local-m5-image",
    model: "qwen-image",
    kind: "image",
    label: "Image generation",
    keyName: null,
    unit: "images",
    startedAt: 0,
    state: "running",
    position: 0,
    priority: null,
    effectivePriority: null,
    elapsedMs: 0,
    ...over,
  };
}

describe("backendStatuses", () => {
  it("combines health, in-flight calls and the last error", () => {
    const statuses = backendStatuses(
      PROVIDERS,
      [
        {
          binding: "HALOGEN",
          status: "ok",
          version: null,
          checkedAt: 100,
          latencyMs: 5,
        },
        {
          binding: "SDCPP",
          status: "down",
          version: null,
          checkedAt: 90,
          latencyMs: 10_000,
        },
      ],
      [
        entry({
          id: "a",
          provider: "local-m5",
          kind: "chat",
          elapsedMs: 3_000,
        }),
        entry({ id: "b", elapsedMs: 70_000 }),
        entry({ id: "c", state: "queued", position: 1, elapsedMs: 20_000 }),
      ],
      [
        {
          provider: "local-m5-image",
          model: "qwen-image-edit",
          kind: "image",
          status_code: 504,
          error_message: "Upstream did not answer within 600 s",
          timestamp: 1234,
        },
      ],
    );
    expect(statuses).toEqual([
      {
        provider: "local-m5",
        binding: "HALOGEN",
        health: "ok",
        checkedAt: 100,
        activity: "busy",
        running: 1,
        queued: 0,
        longestMs: 3_000,
        lastError: null,
      },
      {
        provider: "local-m5-image",
        binding: "SDCPP",
        health: "down",
        checkedAt: 90,
        activity: "queued",
        running: 1,
        queued: 1,
        longestMs: 70_000,
        lastError: {
          timestamp: 1234,
          statusCode: 504,
          kind: "image",
          model: "qwen-image-edit",
          message: "Upstream did not answer within 600 s",
        },
      },
      {
        provider: "local-m5-tts",
        binding: "TTS",
        health: "unknown",
        checkedAt: null,
        activity: "idle",
        running: 0,
        queued: 0,
        longestMs: null,
        lastError: null,
      },
    ]);
  });
});
