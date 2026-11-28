// [fork] W29: the largest image a request may ask for. The image server makes
// one image at a time and keeps going after the client leaves, so one huge
// image blocks every other request (a 2048x2048 one took almost 6 minutes).
import { parsedPixels, isPriceableSize } from "../metrics/image-tokens";

const MAX_IMAGE_SIDE = 1536;
const MAX_IMAGE_PIXELS = 1536 * 1024;

/**
 * Why a request's `size` is refused, or undefined when it is fine. Only an
 * explicit size is checked: unset, `null` and `auto` leave it to the upstream.
 */
export function imageSizeError(size: unknown): string | undefined {
  if (!isPriceableSize(size)) return "size must be WIDTHxHEIGHT or auto";
  const pixels = parsedPixels(size);
  if (pixels === null) return undefined;
  const longestSide = Math.max(...String(size).split("x").map(Number));
  if (longestSide > MAX_IMAGE_SIDE || pixels > MAX_IMAGE_PIXELS) {
    return `size is too large: at most ${MAX_IMAGE_SIDE} per side and ${MAX_IMAGE_PIXELS} pixels in total (such as 1536x1024)`;
  }
  return undefined;
}
