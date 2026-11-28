// [fork] W24: Audit page state and filter options.
import type { AuditFacet } from "../../../dashboard/src/lib/api";
import {
  actionTone,
  actorLabel,
  auditFilterOptions,
  auditParams,
  auditQuery,
  detailsPreview,
  formatDetails,
  parseAuditState,
} from "../../../dashboard/src/lib/auditExplorer";
import { describe, expect, it } from "vitest";

describe("parseAuditState / auditParams", () => {
  it("uses defaults for an empty URL", () => {
    expect(parseAuditState(new URLSearchParams())).toEqual({
      range: "30d",
      filters: {},
      page: 1,
      pageSize: 50,
    });
  });

  it("round-trips every field", () => {
    const raw =
      "range=7d&action=create&resourceType=api_key&userId=u1&page=3&size=100";
    const state = parseAuditState(new URLSearchParams(raw));
    expect(state).toEqual({
      range: "7d",
      filters: { action: "create", resourceType: "api_key", userId: "u1" },
      page: 3,
      pageSize: 100,
    });
    expect(auditParams(state).toString()).toBe(raw);
  });

  it("falls back on invalid values", () => {
    expect(
      parseAuditState(new URLSearchParams("range=1h&page=-4&size=7")),
    ).toEqual({ range: "30d", filters: {}, page: 1, pageSize: 50 });
  });

  it("leaves defaults out of the URL", () => {
    expect(auditParams(parseAuditState(new URLSearchParams())).toString()).toBe(
      "",
    );
  });
});

describe("auditQuery", () => {
  it("maps page to offset and carries filters", () => {
    const state = parseAuditState(
      new URLSearchParams("action=delete&page=3&size=25"),
    );
    expect(
      Object.fromEntries(
        new URLSearchParams(auditQuery(state, { start: 10, end: 20 })),
      ),
    ).toEqual({
      start: "10",
      end: "20",
      limit: "25",
      offset: "50",
      action: "delete",
    });
  });
});

const facet = (
  action: string,
  resource_type: string,
  user_id: string,
  entries: number,
  user_name: string | null = null,
): AuditFacet => ({
  action,
  resource_type,
  user_id,
  user_name,
  user_email: null,
  entries,
});

describe("auditFilterOptions", () => {
  const facets = [
    facet("create", "api_key", "u1", 3, "Ada"),
    facet("delete", "api_key", "u1", 1, "Ada"),
    facet("update", "provider", "u2", 5),
  ];

  it("counts each option across all facets when nothing is selected", () => {
    const o = auditFilterOptions(facets, {});
    expect(o.action).toEqual([
      { value: "update", label: "update (5)" },
      { value: "create", label: "create (3)" },
      { value: "delete", label: "delete (1)" },
    ]);
    expect(o.resourceType).toEqual([
      { value: "provider", label: "provider (5)" },
      { value: "api_key", label: "api_key (4)" },
    ]);
    expect(o.userId).toEqual([
      { value: "u2", label: "u2 (5)" },
      { value: "u1", label: "Ada (4)" },
    ]);
  });

  it("narrows each dropdown by the other selections", () => {
    const o = auditFilterOptions(facets, { resourceType: "api_key" });
    expect(o.action.map((x) => x.value)).toEqual(["create", "delete"]);
    expect(o.userId.map((x) => x.value)).toEqual(["u1"]);
    // Its own dropdown is not narrowed by itself.
    expect(o.resourceType).toHaveLength(2);
  });

  it("keeps a selected value with no entries", () => {
    const o = auditFilterOptions(facets, { action: "invite" });
    expect(o.action).toContainEqual({ value: "invite", label: "invite (0)" });
  });
});

describe("formatting", () => {
  it("labels actors by name, email, then id", () => {
    expect(actorLabel({ user_id: "u", user_name: "N", user_email: "e" })).toBe(
      "N",
    );
    expect(actorLabel({ user_id: "u", user_name: null, user_email: "e" })).toBe(
      "e",
    );
    expect(
      actorLabel({ user_id: "u", user_name: null, user_email: null }),
    ).toBe("u");
  });

  it("formats and previews details", () => {
    expect(formatDetails(null)).toBe("");
    expect(formatDetails("raw")).toBe("raw");
    expect(formatDetails({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(detailsPreview({ a: 1 })).toBe('{"a":1}');
    expect(detailsPreview("x".repeat(100), 10)).toBe(`${"x".repeat(9)}…`);
    expect(detailsPreview(undefined)).toBe("");
  });

  it("colours actions", () => {
    expect(actionTone("create")).toBe("green");
    expect(actionTone("remove")).toBe("red");
    expect(actionTone("rotate")).toBe("blue");
    expect(actionTone("auth")).toBe("gray");
  });
});
