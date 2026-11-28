// [fork] W23: pretty JSON in the trace inspector, long strings shortened,
// with a copy button that copies the full value.
import { displayValue, prettyJson } from "../lib/playgroundTrace";
import { Check, Copy } from "lucide-react";
import { useState } from "react";

export function PlaygroundTraceJson({
  value,
  raw,
  maxHeight = "max-h-[28rem]",
}: {
  value: unknown;
  /** Text to copy instead of the full JSON (e.g. a curl command). */
  raw?: string;
  maxHeight?: string;
}) {
  const [copied, setCopied] = useState(false);
  const shown =
    typeof value === "string" ? value : prettyJson(displayValue(value));
  const copy = () => {
    const full =
      raw ??
      (typeof value === "string" ? value : JSON.stringify(value, null, 2));
    void navigator.clipboard.writeText(full);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="relative">
      <pre
        className={`${maxHeight} overflow-auto whitespace-pre-wrap break-all rounded-md bg-gray-900 p-3 text-xs text-gray-100`}
      >
        {shown}
      </pre>
      <button
        type="button"
        onClick={copy}
        className="absolute right-2 top-2 rounded bg-gray-700 p-1 text-gray-200 hover:bg-gray-600"
        aria-label="Copy"
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </button>
    </div>
  );
}
