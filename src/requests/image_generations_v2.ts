// [fork] W15: OpenAI-compatible image generations for OpenAI-compatible
// providers (typically a self-hosted image server behind a vpc binding).
// [fork] W20: the shared flow (policy, vpc fetcher, rate limit, request row,
// heartbeat) lives in vpc-route.ts.
import { imageCount } from "../metrics/request-kinds";
import { imagePromptError } from "./image-prompt";
import { imageTokensFor, promptForQuality } from "./image-quality";
import { imageSizeError } from "./image-size";
import {
  invalid,
  serveVpcRoute,
  type RouteRequest,
  type VpcRouteInput,
  type VpcRouteSpec,
} from "./vpc-route";

export { IMAGE_GRACE_MS, IMAGE_HEARTBEAT_MS, IMAGE_MAX_MS } from "./vpc-route";

export type ImageGenerationsInput = VpcRouteInput;

interface ImageRequestBody {
  model?: unknown;
  prompt?: unknown;
  size?: unknown;
  quality?: unknown;
  n?: unknown;
  [key: string]: unknown;
}

const IMAGE_GENERATIONS: VpcRouteSpec = {
  kind: "image",
  what: "image generations",
  label: "Image generation",
  heartbeat: true,
  priced: true,
  async parse(request): Promise<RouteRequest | Response> {
    let body: ImageRequestBody;
    try {
      const json = await request.json();
      if (!json || typeof json !== "object" || Array.isArray(json)) {
        return invalid("Invalid request body");
      }
      body = json as ImageRequestBody;
    } catch {
      return invalid("Invalid request body");
    }
    const rawModel = typeof body.model === "string" ? body.model.trim() : "";
    if (!rawModel) return invalid("model is required");
    if (typeof body.prompt !== "string" || !body.prompt.trim()) {
      return invalid("prompt is required");
    }
    const prompt = body.prompt;
    const promptError = imagePromptError(prompt);
    if (promptError) return invalid(promptError);
    // [fork] W19, W29: only a size we can price, within the cap, goes upstream.
    const sizeError = imageSizeError(body.size);
    if (sizeError) return invalid(sizeError);
    return {
      rawModel,
      contentType: "application/json",
      // [fork] W19, W30: the request's size, quality and n as output tokens.
      tokens: (settings) => imageTokensFor(settings, body),
      units: imageCount(body.n),
      body: (upstreamModel, settings) =>
        JSON.stringify({
          ...body,
          prompt: promptForQuality(settings, body.quality, prompt),
          // [fork] W19: the upstream renders the image count that was charged.
          ...("n" in body ? { n: imageCount(body.n) } : {}),
          // [fork] W19: a null size was priced as unset, so it is sent as unset.
          ...(body.size === null ? { size: undefined } : {}),
          model: upstreamModel,
        }),
    };
  },
  send: (client, body, init) =>
    client.imageGenerations(body as string, { signal: init.signal }),
};

export function imageGenerationsV2(
  input: ImageGenerationsInput,
): Promise<Response> {
  return serveVpcRoute(input, IMAGE_GENERATIONS);
}
