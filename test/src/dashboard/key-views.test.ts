import type { ApiKeyView } from "../../../dashboard/src/lib/api";
import { groupKeysByView, keyView } from "../../../dashboard/src/lib/keyViews";
import { describe, expect, it } from "vitest";

const NOW = 1_800_000_000;

describe("keyView", () => {
  it.each([
    ["active", null, null, "active"],
    ["active", NOW + 1, null, "active"],
    ["active", NOW, null, "inactive"],
    ["revoked", null, null, "inactive"],
    ["revoked", NOW - 1, NOW, "archived"],
    ["active", null, NOW, "archived"],
  ] as const)(
    "%s, expires %s, archived %s: %s",
    (status, expiresAt, archivedAt, view) => {
      expect(keyView({ status, expiresAt, archivedAt }, NOW)).toBe(view);
    },
  );
});

describe("groupKeysByView", () => {
  const key = (id: string, status: string, archivedAt: number | null) =>
    ({ id, status, expiresAt: null, archivedAt }) as ApiKeyView;

  it("puts each key in one view, in list order", () => {
    const groups = groupKeysByView(
      [
        key("a", "active", null),
        key("b", "revoked", NOW),
        key("c", "revoked", null),
        key("d", "active", null),
      ],
      NOW,
    );
    expect(groups.active.map((k) => k.id)).toEqual(["a", "d"]);
    expect(groups.inactive.map((k) => k.id)).toEqual(["c"]);
    expect(groups.archived.map((k) => k.id)).toEqual(["b"]);
  });

  it("returns empty views for an empty list", () => {
    expect(groupKeysByView([], NOW)).toEqual({
      active: [],
      inactive: [],
      archived: [],
    });
  });
});
