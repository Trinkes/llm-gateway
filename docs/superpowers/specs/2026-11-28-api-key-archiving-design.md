# API key archiving (fork W27)

Status: approved 2026-11-28.

## Intent

The API Keys page keeps every key forever, so old keys clutter the list.
Working keys should be what you see by default, and keys you are done with
should be easy to put away without losing their usage history.

## Goals

- The page has three views with counts. Every key is in exactly one view:

  | View | Shows | Actions |
  | --- | --- | --- |
  | Active (default) | Working keys | Edit, Rotate, Revoke, Archive |
  | Inactive | Revoked or expired keys, not archived | Edit, Rotate, Archive; Revoke if expired but not revoked |
  | Archived | Archived keys | Unarchive |

- Archiving asks for confirmation, then revokes and archives in one DB update.
- Unarchiving moves the key to Inactive, still revoked.
- Archive and unarchive are recorded in the audit log.
- Rotating an archived key, or setting it to active, returns `409`. The DB
  update itself also checks `archived_at`, so a simultaneous archive cannot
  leave a working key hidden.
- When the playground requests a new secret, its key is unarchived and
  reactivated in the same row. If that key expires, it shows in Inactive until
  the next request.

## Non-goals

- No hard delete, no bulk or automatic archiving.
- No change to authentication or the expiry alerts.
- No change to which keys the usage pages list.

## Constraints

- One migration adds a nullable `archived_at` (unix seconds). "Expired" is
  still worked out from `expires_at`; `status` stays `active` or `revoked`.
- `GET /api/keys` still returns every key; the page filters. Key detail pages
  and the Requests key filter share that list and must keep working.
- No extra D1 round trips on the existing endpoints.
- Apply the migration to production before pushing to `main`: a push deploys
  automatically, and the new code needs the column.

## Approaches

- **Both auto-hide and Archive (picked).** Auto-hide cleans up by default;
  Archive separates keys you are done with from ones you might reactivate.
  Costs one migration. An expired key leaves the default view by itself, so it
  could be missed; the Inactive count and the existing 7-day and 1-day expiry
  alerts offset that.
- **Archive only.** You choose what to hide, but nothing is tidied for you.
- **Auto-hide only.** No migration, but reusable keys stay mixed with ones you
  are done with.
- **`archived` as a third status.** Dropped: changes authentication code for
  something that only affects display.

## Testing

Cover the API, both guards (including an archive landing mid-request), the
playground, and view filtering.

## Left to the builder

View switcher styling, icons and confirmation wording, using existing
dashboard components.
