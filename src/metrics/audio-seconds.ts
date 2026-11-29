// [fork] W35: whole audio seconds of a transcription, the unit of its request
// row. They only feed the dashboards: pricing uses the reply's tokens (W21).

const decoder = new TextDecoder();

/** Enough for a WAV header; the file itself is never read whole. */
const HEADER_BYTES = 65_536;

/** The duration the reply gives, else the uploaded WAV's, else null. */
export async function audioSeconds(
  reply: Uint8Array | undefined,
  file: Blob,
): Promise<number | null> {
  return (reply && replySeconds(reply)) ?? (await wavSeconds(file));
}

/** `usage.seconds` (OpenAI duration usage), else `duration` (verbose_json). */
export function replySeconds(reply: Uint8Array): number | null {
  try {
    const json = JSON.parse(decoder.decode(reply)) as {
      usage?: { seconds?: unknown };
      duration?: unknown;
    } | null;
    return wholeSeconds(json?.usage?.seconds) ?? wholeSeconds(json?.duration);
  } catch {
    return null;
  }
}

/** A WAV file's data length over its byte rate; null for any other file. */
export async function wavSeconds(file: Blob): Promise<number | null> {
  try {
    const view = new DataView(await file.slice(0, HEADER_BYTES).arrayBuffer());
    if (tag(view, 0) !== "RIFF" || tag(view, 8) !== "WAVE") return null;
    let byteRate = 0;
    for (let at = 12; at + 8 <= view.byteLength;) {
      const id = tag(view, at);
      const size = view.getUint32(at + 4, true);
      if (id === "fmt ") byteRate = view.getUint32(at + 16, true);
      if (id === "data") {
        // A streamed WAV has a placeholder size larger than the file.
        return wholeSeconds(Math.min(size, file.size - at - 8) / byteRate);
      }
      at += 8 + size + (size % 2);
    }
    return null;
  } catch {
    // A header cut short reads past the end of the view.
    return null;
  }
}

function tag(view: DataView, at: number): string {
  return String.fromCharCode(
    ...[0, 1, 2, 3].map((offset) => view.getUint8(at + offset)),
  );
}

/** Rounded up; null unless a finite number above 0. */
function wholeSeconds(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.ceil(value)
    : null;
}
