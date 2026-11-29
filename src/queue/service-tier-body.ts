// [fork] W31: `service_tier` only sets the call's priority here; a queued
// backend must not get it.
const FIELD = "service_tier";

/** `tier` is undefined if missing, or if a form sends it more than once or as a file. */
export function takeServiceTier(body: BodyInit): {
  tier: unknown;
  body: BodyInit;
} {
  if (body instanceof FormData) return takeFromForm(body);
  if (typeof body === "string") return takeFromJson(body);
  return { tier: undefined, body };
}

function takeFromForm(form: FormData): { tier: unknown; body: FormData } {
  const values = form.getAll(FIELD);
  const copy = new FormData();
  for (const [key, value] of form.entries()) {
    if (key !== FIELD) copy.append(key, value);
  }
  const single = values.length === 1 && typeof values[0] === "string";
  return { tier: single ? values[0] : undefined, body: copy };
}

function takeFromJson(body: string): { tier: unknown; body: string } {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { tier: undefined, body };
  }
  if (
    typeof json !== "object" ||
    json === null ||
    Array.isArray(json) ||
    !(FIELD in json)
  ) {
    return { tier: undefined, body };
  }
  const { [FIELD]: tier, ...rest } = json as Record<string, unknown>;
  return { tier, body: JSON.stringify(rest) };
}
