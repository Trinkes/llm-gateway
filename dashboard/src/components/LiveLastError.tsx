// [fork] W26: a backend's last failed request (24 h), closed until clicked.
// Kept apart from health: most are requests the backend rightly rejected.
import type { LastError } from "../lib/api";
import { fmtDateTime } from "../lib/format";

export function LiveLastError({ error }: { error: LastError }) {
  return (
    <details className="mt-1 max-w-md text-xs font-normal text-gray-500">
      <summary className="cursor-pointer">
        Last error (24 h): {error.statusCode}
      </summary>
      <p className="mt-1">
        {error.model} · {fmtDateTime(error.timestamp).full}
      </p>
      {error.message && <p className="mt-1 break-words">{error.message}</p>}
    </details>
  );
}
