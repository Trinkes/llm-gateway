// [fork] W35: a PCM WAV file for audio tests.
export interface WavOptions {
  byteRate?: number;
  /** What the data chunk's header claims; the real length by default. */
  claimedBytes?: number;
  /** Put a LIST chunk of this many bytes (odd ones are padded) before data. */
  listBytes?: number;
}

export function wavBytes(
  dataBytes: number,
  { byteRate = 32_000, claimedBytes = dataBytes, listBytes }: WavOptions = {},
): Uint8Array<ArrayBuffer> {
  const list = listBytes === undefined ? 0 : 8 + listBytes + (listBytes % 2);
  const out = new Uint8Array(44 + list + dataBytes);
  const view = new DataView(out.buffer);
  const ascii = (at: number, s: string) =>
    out.set(new TextEncoder().encode(s), at);
  ascii(0, "RIFF");
  view.setUint32(4, out.byteLength - 8, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint32(28, byteRate, true);
  if (listBytes !== undefined) {
    ascii(36, "LIST");
    view.setUint32(40, listBytes, true);
  }
  ascii(36 + list, "data");
  view.setUint32(40 + list, claimedBytes, true);
  return out;
}
