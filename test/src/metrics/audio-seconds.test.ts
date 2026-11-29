// [fork] W35: whole audio seconds of a transcription.
import { wavBytes } from "./wav-fixture";
import { describe, expect, it, vi } from "vitest";
import {
  audioSeconds,
  replySeconds,
  wavSeconds,
} from "~/src/metrics/audio-seconds";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("replySeconds", () => {
  it.each([
    ['{"usage":{"type":"duration","seconds":12.2}}', 13],
    ['{"duration":4}', 4],
    ['{"usage":{"seconds":"9"},"duration":2.5}', 3],
  ])("reads %s as %i s", (reply, seconds) => {
    expect(replySeconds(bytes(reply))).toBe(seconds);
  });

  it.each([
    '{"text":"x"}',
    "not json",
    "null",
    '{"duration":0}',
    '{"duration":-1}',
    '{"duration":1e999}',
  ])("is null for %s", (reply) => {
    expect(replySeconds(bytes(reply))).toBeNull();
  });
});

describe("wavSeconds", () => {
  it("rounds the data length over the byte rate up", async () => {
    expect(await wavSeconds(new Blob([wavBytes(96_001)]))).toBe(4);
  });

  it("skips chunks before the data, with their padding", async () => {
    const wav = wavBytes(64_000, { listBytes: 5 });
    expect(await wavSeconds(new Blob([wav]))).toBe(2);
  });

  it("uses the real length of a streamed file with a placeholder size", async () => {
    const wav = wavBytes(64_000, { claimedBytes: 0xffffffff });
    expect(await wavSeconds(new Blob([wav]))).toBe(2);
  });

  it("reads only the start of the file", async () => {
    const file = new Blob([wavBytes(320_000)]);
    const slice = vi.spyOn(file, "slice");
    const whole = vi.spyOn(file, "arrayBuffer");
    expect(await wavSeconds(file)).toBe(10);
    expect(slice).toHaveBeenCalledWith(0, 65_536);
    expect(whole).not.toHaveBeenCalled();
  });

  it.each<[string, Uint8Array<ArrayBuffer>]>([
    ["an empty file", new Uint8Array()],
    ["another format", bytes("OggS".padEnd(64))],
    ["RIFF that is not WAVE", bytes("RIFF....AVI ".padEnd(64))],
    ["no data chunk", wavBytes(0).slice(0, 36)],
    ["a cut fmt chunk", wavBytes(0).slice(0, 30)],
    ["a zero byte rate", wavBytes(100, { byteRate: 0 })],
    ["an empty data chunk", wavBytes(0)],
  ])("is null for %s", async (_, wav) => {
    expect(await wavSeconds(new Blob([wav]))).toBeNull();
  });
});

describe("audioSeconds", () => {
  const file = new Blob([wavBytes(64_000)]);

  it("prefers the duration the reply gives", async () => {
    expect(await audioSeconds(bytes('{"duration":7}'), file)).toBe(7);
  });

  it("falls back to the WAV header, also without a reply", async () => {
    expect(await audioSeconds(bytes("{}"), file)).toBe(2);
    expect(await audioSeconds(undefined, file)).toBe(2);
  });
});
