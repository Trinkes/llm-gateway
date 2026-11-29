// [fork] W30: what `quality` means for one provider. `settings.imageQuality`
// maps low/medium/high to the sd-cpp step schedule (`sigmas`) to render with
// and its share of the full price (`cost`, from measured GPU time). A quality
// it does not list renders with the server's own schedule at the full price,
// so `{}` charges every quality the same. Without the setting, prices follow
// OpenAI's counts and the prompt is left alone.
import { imageOutputTokens, imageQuality } from "../metrics/image-tokens";
import { imageCount } from "../metrics/request-kinds";
import { NATIVE_SETTINGS_TAG } from "./image-prompt";

/** The full schedule's step count; `cost` cannot go above the full price. */
const MAX_STEPS = 8;
const QUALITIES = ["low", "medium", "high"];

interface QualityLevel {
  sigmas: number[];
  cost: number;
}

type Settings = Record<string, unknown>;

function levelsOf(
  settings: Settings,
): Partial<Record<string, QualityLevel>> | undefined {
  return settings.imageQuality as
    Partial<Record<string, QualityLevel>> | undefined;
}

/** Output tokens to price and rate-limit an image request at. */
export function imageTokensFor(
  settings: Settings,
  params: { size?: unknown; quality?: unknown; n?: unknown },
): number {
  const levels = levelsOf(settings);
  if (!levels) return imageOutputTokens(params);
  const cost = levels[imageQuality(params.quality)]?.cost ?? 1;
  const full = imageOutputTokens({ size: params.size, quality: "high" });
  return Math.ceil(full * cost) * imageCount(params.n);
}

/**
 * The prompt to send upstream, with the quality's schedule in sd-cpp's native
 * settings tag. Only for a client prompt that imagePromptError let through:
 * sd-cpp reads the first tag, which must be this one.
 */
export function promptForQuality(
  settings: Settings,
  quality: unknown,
  prompt: string,
): string {
  const level = levelsOf(settings)?.[imageQuality(quality)];
  if (!level) return prompt;
  const native = { sample_params: { custom_sigmas: level.sigmas } };
  return `${prompt} ${NATIVE_SETTINGS_TAG}${JSON.stringify(native)}</sd_cpp_extra_args>`;
}

/** Validate a `settings.imageQuality` value for saving. */
export function validateImageQuality(
  value: unknown,
): Record<string, QualityLevel> {
  const fail = (why: string): never => {
    throw new Error(`settings.imageQuality ${why}`);
  };
  if (!isObject(value)) {
    return fail("must be an object of quality → { sigmas, cost }");
  }
  for (const [quality, level] of Object.entries(value)) {
    if (!QUALITIES.includes(quality)) {
      fail(`allows only ${QUALITIES.join(", ")}`);
    }
    if (
      !isObject(level) ||
      Object.keys(level).some((key) => key !== "sigmas" && key !== "cost")
    ) {
      return fail(`.${quality} must be { sigmas, cost }`);
    }
    if (!isSchedule(level.sigmas)) {
      fail(
        `.${quality}.sigmas must be 2 to ${MAX_STEPS + 1} falling numbers ending in 0`,
      );
    }
    if (
      typeof level.cost !== "number" ||
      !(level.cost > 0 && level.cost <= 1)
    ) {
      fail(`.${quality}.cost must be above 0 and at most 1`);
    }
  }
  return value as Record<string, QualityLevel>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** sd-cpp runs one step per sigma after the first, down to the final 0. */
function isSchedule(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    value.length <= MAX_STEPS + 1 &&
    value.every(
      (sigma, i) => Number.isFinite(sigma) && (i === 0 || sigma < value[i - 1]),
    ) &&
    value[value.length - 1] === 0
  );
}
