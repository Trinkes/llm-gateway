# API Key Archiving Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show working API keys by default, and let admins archive and unarchive keys without losing history.

**Architecture:** A nullable `archived_at` column is separate from `status`, so authentication is unchanged. The API enforces that an archived key is never active; the playground endpoint is the only path that reactivates one, and it unarchives in the same update. The list endpoint returns every key and the dashboard sorts them into views.

**Tech Stack:** Cloudflare Workers, Hono, D1, React, TanStack Query, Vitest (Workers pool)

**Spec:** `docs/superpowers/specs/2026-11-28-api-key-archiving-design.md`

## Global Constraints

- `archived_at` is nullable unix seconds; `status` stays `active` or `revoked`.
- No changes to authentication or the expiry alerts.
- `GET /api/keys` returns every key. Existing endpoints gain no D1 round trips.
- 409 body: `{ "error": "API key is archived. Unarchive it first." }`
- Top-level imports only. No deployment, client or host names in code, docs or commits.
- Commit messages have no `Co-Authored-By` line.
- Do not push, or touch production, without the user's go-ahead.

## Review Focus

1. A key is archived while a rotate or PATCH-to-active is in progress: 409, and the key stays revoked (Task 1).
2. A stale tab unarchives a key that is already active again: it stays active (Task 1).
3. A key is archived twice: the first `archived_at` is kept (Task 1).
4. A key expires at exactly the current second: it is Inactive, matching auth's `expires_at <= now` (Task 3).
5. An archived key is also expired, or still says `active`: it shows only in Archived (Task 3).

---

### Task 1: Archive API and guards

**Files:**
- Create: `migrations/0011_api_key_archived_at.sql`
- Modify: `src/api/keys.ts`
- Test: `test/src/api/keys.test.ts`

**Interfaces:**
- Produces: column `api_keys.archived_at INTEGER`; `archivedAt: number | null` on every key returned by `GET /api/keys`, `PATCH /api/keys/:id` and the two new endpoints.
- Produces: `POST /api/keys/:id/archive` and `POST /api/keys/:id/unarchive`, with no body. Both return `200 { key }`, `400` for an invalid id and `404` for an unknown key. The existing `/api/keys/*` middleware already limits writes to admins.

- [ ] **Step 1: Write the failing tests**

Add `archived_at INTEGER` to the `api_keys` table in this file. Add these helpers:

```ts
async function storedState(id: string) {
  return env.DB.prepare("SELECT status, archived_at FROM api_keys WHERE id = ?")
    .bind(id)
    .first<{ status: string; archived_at: number | null }>();
}

const post = (app: Hono<AppBindings>, id: string, action: string) =>
  fetchJson(app, `/api/keys/${id}/${action}`, { method: "POST" });

/** A JSON body that archives the key when the handler reads it, after its first lookup. */
function archiveOnRead(method: string, id: string, body: unknown): RequestInit {
  const stream = new ReadableStream(
    {
      async pull(controller) {
        await env.DB.prepare(
          "UPDATE api_keys SET status = 'revoked', archived_at = 123 WHERE id = ?",
        )
          .bind(id)
          .run();
        controller.enqueue(new TextEncoder().encode(JSON.stringify(body)));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return { ...jsonInit(method, body), body: stream, duplex: "half" } as RequestInit;
}
```

Add `describe("API key archiving")`. Each test creates its own key with `createKey`:

- `archives and revokes in one step, keeping the first archive time`: archive returns 200 with `key.status === "revoked"` and a numeric `key.archivedAt`. Set `archived_at = 123` in the DB and archive again: `key.archivedAt === 123`. `GET /api/keys` still includes the key, with `archivedAt === 123`.
- `unarchives to revoked`: archive, then unarchive: 200, `key.archivedAt === null`, `key.status === "revoked"`.
- `unarchive leaves an active key active`: unarchive a new key: 200, `key.status === "active"`.
- `audits archive and unarchive`: after both calls, the `audit_logs` actions for that `resource_id` include `"archive"` and `"unarchive"`.
- `refuses to rotate or activate an archived key`: rotate and PATCH `{ status: "active" }` both return 409 with the exact body from Global Constraints. `storedState` still has `status: "revoked"` and a non-null `archived_at`. Set `expires_at = 1` and rotate again: still 409, not 400.
- `allows other edits to an archived key`: PATCH `{ name: "renamed" }` returns 200 with `key.name === "renamed"` and a non-null `key.archivedAt`.
- `refuses to rotate when archived mid-request`: `app.request` on `/rotate` with `archiveOnRead("POST", id, { expiresAt: null })` returns 409; `storedState(id)` equals `{ status: "revoked", archived_at: 123 }`, and `key_hash` is unchanged.
- `refuses to activate when archived mid-request`: the same for PATCH with `archiveOnRead("PATCH", id, { status: "active" })`; `storedState(id)` equals `{ status: "revoked", archived_at: 123 }`.
- `rejects invalid, unknown and other-tenant keys`: for each action, `bad!id` returns 400 and `key_missing` returns 404. A key whose `organization_id` was changed to `org_2` in the DB returns 404, and its `storedState` is unchanged.

- [ ] **Step 2: Run the tests and check that they fail**

Run: `npx vitest run test/src/api/keys.test.ts`
Expected: the new tests fail (missing endpoints and guards); existing tests pass.

- [ ] **Step 3: Add the migration**

```sql
-- [fork] W27: when the key was archived (unix seconds); NULL = not archived.
-- An archived key is always revoked, so authentication only checks status.
ALTER TABLE api_keys ADD COLUMN archived_at INTEGER;
```

- [ ] **Step 4: Implement the API in `src/api/keys.ts`**

- Add `archived_at: number | null` to `KeyRow` and `publicKeyView`'s row type, and return it as `archivedAt`. Select it in the GET query and PATCH's final query. `POST /api/keys` does not use `publicKeyView`; add `archivedAt: null` to its response.
- Archive, in one statement: `UPDATE api_keys SET status = 'revoked', archived_at = COALESCE(archived_at, ?) WHERE id = ? AND organization_id = ? RETURNING …` with the `KeyRow` columns. No row means 404.
- Unarchive: the same shape with `SET archived_at = NULL`. Do not set `status`; archiving already revoked the key, and the key may have been reactivated by the playground since the page loaded.
- Call `auditLog` with `resourceType: "api_key"` and action `"archive"` or `"unarchive"`.
- Rotate: add `archived_at` to the existing lookup and return 409 right after the 404 check, before expiry validation. Add `AND archived_at IS NULL` to the UPDATE, and return 409 before the audit log if `meta.changes` is 0.
- PATCH: only when `body.status === "active"`, add `AND archived_at IS NULL` to the UPDATE, and return 409 before spend-cap reconciliation and the audit log if `meta.changes` is 0. That covers both already-archived keys and the race, so no lookup change is needed.

- [ ] **Step 5: Run the tests and checks**

Run: `npx vitest run test/src/api/keys.test.ts && npm run tsc && npm run lint`
Expected: all tests pass, and neither check reports errors.

- [ ] **Step 6: Commit**

```bash
git add docs/superpowers migrations/0011_api_key_archived_at.sql src/api/keys.ts test/src/api/keys.test.ts
git commit -m "feat(keys): archive and unarchive API keys"
```

### Task 2: Unarchive on playground use

**Files:**
- Modify: `src/api/playground.ts`
- Test: `test/src/api/playground.test.ts`

**Interfaces:**
- Consumes: `archived_at` and `POST /api/keys/:id/archive` from Task 1.
- Produces: `POST /api/playground/key` always returns a key that is active and not archived. Its response does not change.

- [ ] **Step 1: Write the failing test**

Add `archived_at INTEGER` to this file's `api_keys` table, and `archived_at: number | null` to its `Row` type and `playgroundRows` query. Add this test:

```ts
it("unarchives and reactivates the same key", async () => {
  const session = sessionFor("user_archived", "org_archived");
  const first = await issue(session);
  const archived = await buildApp(session).request(
    `/api/keys/${first.body.id}/archive`,
    { method: "POST" },
    env as never,
  );
  expect(archived.status).toBe(200);

  const second = await issue(session);
  expect(second.status).toBe(200);
  expect(second.body.id).toBe(first.body.id);
  const rows = await playgroundRows("org_archived");
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ status: "active", archived_at: null });
});
```

- [ ] **Step 2: Run the test and check that it fails**

Run: `npx vitest run test/src/api/playground.test.ts`
Expected: the new test fails because `archived_at` is still set.

- [ ] **Step 3: Add `archived_at = NULL` to the existing UPDATE in `src/api/playground.ts`**

- [ ] **Step 4: Run the tests and check that they pass**

Run: `npx vitest run test/src/api/playground.test.ts test/src/api/keys.test.ts`
Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/api/playground.ts test/src/api/playground.test.ts
git commit -m "feat(playground): unarchive the playground key when it is used"
```

### Task 3: Key views in the dashboard

**Files:**
- Create: `dashboard/src/lib/keyViews.ts`
- Modify: `dashboard/src/lib/api.ts`, `dashboard/src/pages/ApiKeysPage.tsx`, `FORK.md`
- Test: `test/src/dashboard/key-views.test.ts`

**Interfaces:**
- Consumes: `archivedAt` and the two endpoints from Task 1; `expiryState(expiresAt, nowSeconds)` from `dashboard/src/lib/keyExpiry.ts`.
- Produces, in `keyViews.ts`:
  - `type KeyView = "active" | "inactive" | "archived"`
  - `keyView(key: Pick<ApiKeyView, "status" | "expiresAt" | "archivedAt">, nowSeconds: number): KeyView`
  - `groupKeysByView(keys: ApiKeyView[], nowSeconds: number): Record<KeyView, ApiKeyView[]>`, which keeps the input order.
- Produces: `ApiKeyView.archivedAt: number | null`.

- [ ] **Step 1: Write the failing test**

```ts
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
  ] as const)("%s, expires %s, archived %s: %s", (status, expiresAt, archivedAt, view) => {
    expect(keyView({ status, expiresAt, archivedAt }, NOW)).toBe(view);
  });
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
    expect(groupKeysByView([], NOW)).toEqual({ active: [], inactive: [], archived: [] });
  });
});
```

- [ ] **Step 2: Run the test and check that it fails**

Run: `npx vitest run test/src/dashboard/key-views.test.ts`
Expected: FAIL, because `keyViews` does not exist.

- [ ] **Step 3: Implement `keyViews.ts` and add `archivedAt` to `ApiKeyView`**

Check in this order: archived, then revoked or expired, then active. Use `expiryState` to decide whether a key has expired.

- [ ] **Step 4: Run the test and check that it passes**

Run: `npx vitest run test/src/dashboard/key-views.test.ts`
Expected: all tests pass.

- [ ] **Step 5: Update `ApiKeysPage.tsx`**

- Add a button group above the table: `Active (n)`, `Inactive (n)` and `Archived (n)`. Start on Active, use `aria-pressed` for the selected view, and let the buttons wrap on narrow screens.
- Keep the "No API keys yet" message for when there are no keys at all. If only the selected view is empty, keep the buttons and show "No active keys", "No inactive keys" or "No archived keys".
- Active and Inactive rows keep Edit, Rotate and the existing `status === "active"` check for Revoke, and gain Archive. Archived rows show only Unarchive. Use the lucide `Archive` and `ArchiveRestore` icons; `title` and `aria-label` are "Archive" and "Unarchive".
- Archive opens a `ConfirmModal` with the title `Archive key "<name>"?`, the button "Archive Key" and `tone="danger"`. Message: "This revokes the key immediately and moves it to Archived. Its usage history is kept. Unarchiving it later will not reactivate it." If `name === "Playground"`, add: "The next playground request for a new key will unarchive and reactivate it."
- Unarchive runs without confirmation.
- Archive and unarchive clear the previous error when they start, refresh `["keys"]` on success, and show failures in the existing error box.
- Rotate also refreshes `["keys"]` on success, because rotating a revoked key moves it to Active.

- [ ] **Step 6: Document the change**

Add a `W27 API key archiving` row after W25 in the `FORK.md` table, covering the three views, `archived_at`, both endpoints, the 409 guards, the playground exception, and applying migration `0011` before deploying.

- [ ] **Step 7: Run all checks**

Run: `npm test && npm run lint && npm run build`
Expected: all tests pass, and lint and both builds report no errors.

- [ ] **Step 8: Check it in a browser against local data**

Run `npm run db:migrate:local`, then start the local dashboard with test keys: one working, one expired, one revoked. Check:
- Each key appears only in its own view, with the right count and actions.
- Archiving the working key asks for confirmation and moves it to Archived. Unarchiving moves it to Inactive, still revoked. Rotating it moves it to Active.
- An archived key's detail page opens, and its name still appears in the Requests key filter.
- The view buttons fit at 375 px wide, and the console has no errors.

- [ ] **Step 9: Commit**

```bash
git add dashboard/src/lib/keyViews.ts dashboard/src/lib/api.ts dashboard/src/pages/ApiKeysPage.tsx test/src/dashboard/key-views.test.ts FORK.md
git commit -m "feat(dashboard): active, inactive and archived key views"
```

## Rollout (only with the user's go-ahead)

1. Apply migration `0011` to production: `npm run migrate -- --d1 <D1_DATABASE_ID>`. The current code ignores the new column, so this is safe to do first.
2. Confirm that `archived_at` exists: `PRAGMA table_info(api_keys)`.
3. Push to `main`, which deploys automatically, then check the new version is live.
4. With a temporary key: archive it (requests with it return 403), try to rotate it (409), then unarchive it (requests still return 403). Archive it again when finished.
5. Record the deployment in the hosting repo's deployment log.

To roll back, deploy the previous version and leave the column in place. The old code ignores it, so archived keys stay revoked but show in the list again. It can also reactivate an archived key without clearing `archived_at`. Before redeploying the new version, clear it on any active key: `UPDATE api_keys SET archived_at = NULL WHERE status = 'active' AND archived_at IS NOT NULL`.
