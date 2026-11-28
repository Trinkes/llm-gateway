// [fork] W24: the tenant's audit log (Audit page), owner/admin only.
import type { AppBindings } from "../app";
import { auditFacets, listAuditEntries } from "../audit/audit-query";
import { requireAdmin } from "../middlewares/rbac";
import { Hono } from "hono";

export const AUDIT_DEFAULT_LIMIT = 50;
export const AUDIT_MAX_LIMIT = 200;
const FILTER_MAX_LENGTH = 128;

export const auditRouter = new Hono<AppBindings>();

// Also mounted behind requireAdmin in app.ts; repeated here so the router is
// never reachable by members on its own.
auditRouter.use("*", requireAdmin());

type Query = (key: string) => string | undefined;

/** Optional unix-seconds param: undefined when absent, null when invalid. */
function unixSeconds(value: string | undefined): number | undefined | null {
  if (value === undefined || value === "") return undefined;
  return /^\d+$/.test(value) ? Number(value) : null;
}

/** Optional text filter: undefined when absent, null when too long. */
function textFilter(value: string | undefined): string | undefined | null {
  if (value === undefined || value === "") return undefined;
  return value.length <= FILTER_MAX_LENGTH ? value : null;
}

function parseRange(
  q: Query,
): { start?: number; end?: number } | { error: string } {
  const start = unixSeconds(q("start"));
  const end = unixSeconds(q("end"));
  if (start === null || end === null) {
    return { error: "start and end must be unix seconds" };
  }
  if (start !== undefined && end !== undefined && start >= end) {
    return { error: "start must be before end" };
  }
  return { start, end };
}

function parsePaging(q: Query): { limit: number; offset: number } | null {
  const limitRaw = q("limit");
  const offsetRaw = q("offset");
  if (limitRaw !== undefined && !/^\d+$/.test(limitRaw)) return null;
  if (offsetRaw !== undefined && !/^\d+$/.test(offsetRaw)) return null;
  const limit = limitRaw === undefined ? AUDIT_DEFAULT_LIMIT : Number(limitRaw);
  return {
    limit: Math.min(Math.max(limit, 1), AUDIT_MAX_LIMIT),
    offset: offsetRaw === undefined ? 0 : Number(offsetRaw),
  };
}

// GET /api/audit?action=&resourceType=&userId=&start=&end=&limit=&offset=
// Newest-first entries with actor names, plus the total match count.
auditRouter.get("/", async (c) => {
  const orgId = c.get("session")!.organizationId!;
  const q: Query = (k) => c.req.query(k);
  const range = parseRange(q);
  if ("error" in range) return c.json({ error: range.error }, 400);
  const paging = parsePaging(q);
  if (!paging) {
    return c.json({ error: "limit and offset must be whole numbers" }, 400);
  }
  const action = textFilter(q("action"));
  const resourceType = textFilter(q("resourceType"));
  const userId = textFilter(q("userId"));
  if (action === null || resourceType === null || userId === null) {
    return c.json({ error: "filter value too long" }, 400);
  }

  const { entries, total } = await listAuditEntries(
    c.env,
    { organizationId: orgId, action, resourceType, userId, ...range },
    paging.limit,
    paging.offset,
  );
  return c.json({ entries, total, ...paging });
});

// GET /api/audit/facets?start=&end= — actions, resource types and actors in
// the window, for the filter dropdowns.
auditRouter.get("/facets", async (c) => {
  const orgId = c.get("session")!.organizationId!;
  const range = parseRange((k) => c.req.query(k));
  if ("error" in range) return c.json({ error: range.error }, 400);
  const facets = await auditFacets(c.env, { organizationId: orgId, ...range });
  return c.json({ facets });
});
