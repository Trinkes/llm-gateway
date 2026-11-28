// [fork] W24: read side of the audit log (Audit page).

export interface AuditFilters {
  organizationId: string;
  action?: string;
  resourceType?: string;
  /** The acting user's id. */
  userId?: string;
  /** Inclusive lower bound, unix seconds. */
  start?: number;
  /** Exclusive upper bound, unix seconds. */
  end?: number;
}

/** One audit row as the dashboard reads it. */
export interface AuditEntry {
  id: string;
  timestamp: number;
  action: string;
  resource_type: string;
  resource_id: string | null;
  user_id: string;
  /** Null when the user was deleted. */
  user_name: string | null;
  user_email: string | null;
  /** Parsed JSON; the raw text when it is not JSON; null when absent. */
  details: unknown;
}

/** Entry count per action + resource type + actor, for filter dropdowns. */
export interface AuditFacet {
  action: string;
  resource_type: string;
  user_id: string;
  user_name: string | null;
  user_email: string | null;
  entries: number;
}

type AuditRow = Omit<AuditEntry, "details"> & {
  details: string | null;
};

function whereClause(filters: AuditFilters): {
  sql: string;
  params: (string | number)[];
} {
  const where = ["a.organization_id = ?"];
  const params: (string | number)[] = [filters.organizationId];
  if (filters.action) {
    where.push("a.action = ?");
    params.push(filters.action);
  }
  if (filters.resourceType) {
    where.push("a.resource_type = ?");
    params.push(filters.resourceType);
  }
  if (filters.userId) {
    where.push("a.user_id = ?");
    params.push(filters.userId);
  }
  if (filters.start !== undefined) {
    where.push("a.timestamp >= ?");
    params.push(filters.start);
  }
  if (filters.end !== undefined) {
    where.push("a.timestamp < ?");
    params.push(filters.end);
  }
  return { sql: where.join(" AND "), params };
}

function parseDetails(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * One page of the tenant's audit log, newest first, plus the total match
 * count. Actor names come from a join; the count and the page go in one D1
 * batch (one round trip), so the total stays right past the last page.
 */
export async function listAuditEntries(
  env: Env,
  filters: AuditFilters,
  limit: number,
  offset: number,
): Promise<{ entries: AuditEntry[]; total: number }> {
  const where = whereClause(filters);
  const [count, page] = await env.DB.batch([
    env.DB.prepare(
      `SELECT COUNT(*) AS total FROM audit_logs a WHERE ${where.sql}`,
    ).bind(...where.params),
    env.DB.prepare(
      `SELECT a.id, a.timestamp, a.action, a.resource_type, a.resource_id,
              a.user_id, u.name AS user_name, u.email AS user_email, a.details
       FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
       WHERE ${where.sql}
       ORDER BY a.timestamp DESC, a.rowid DESC
       LIMIT ? OFFSET ?`,
    ).bind(...where.params, limit, offset),
  ]);
  const entries = (page.results as AuditRow[]).map(({ details, ...row }) => ({
    ...row,
    details: parseDetails(details),
  }));
  const total = (count.results[0] as { total?: number } | undefined)?.total;
  return { entries, total: Number(total ?? 0) };
}

/** Actions, resource types and actors present in the tenant's log. */
export async function auditFacets(
  env: Env,
  filters: Pick<AuditFilters, "organizationId" | "start" | "end">,
): Promise<AuditFacet[]> {
  const where = whereClause(filters);
  const { results } = await env.DB.prepare(
    `SELECT a.action, a.resource_type, a.user_id, u.name AS user_name,
            u.email AS user_email, COUNT(*) AS entries
     FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
     WHERE ${where.sql}
     GROUP BY a.action, a.resource_type, a.user_id
     ORDER BY entries DESC`,
  )
    .bind(...where.params)
    .all<AuditFacet>();
  return results;
}
