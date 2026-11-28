// [fork] W26: the latest request in one line; its details are on Requests.
import type { RequestRow } from "../lib/api";
import { fmtDateTime, fmtMs, fmtTps, rowDecodeTps } from "../lib/format";
import { Link } from "react-router-dom";

export function LiveLastRequest({ request: r }: { request: RequestRow }) {
  const speed =
    r.kind_unit === "tokens"
      ? fmtTps(rowDecodeTps(r.tokens_output, r.decode_ms))
      : fmtMs(r.latency_ms);
  return (
    <p className="text-sm text-gray-500">
      Last request: {r.kind_label} · {r.model} · {speed} ·{" "}
      {fmtDateTime(r.timestamp).full} ·{" "}
      <Link
        to={`/requests?request=${encodeURIComponent(r.id)}`}
        className="text-indigo-600 hover:underline"
      >
        View request
      </Link>
    </p>
  );
}
