import { getOrCreateSetting } from "../db/settings";
import { randomBytes, toBase64 } from "../utils/crypto";

/**
 * Runtime secrets for a self-serve deployment.
 *
 * `BETTER_AUTH_SECRET` and `ENCRYPTION_KEY` are no longer required as wrangler
 * secrets. On first boot each is generated (32 random bytes, base64) and
 * persisted in `system_settings`, then read back for every later request.
 * Explicit env overrides still win when provided.
 */

// [fork] W33: cache values, never promises. A pending promise belongs to the
// request that created it; if that request ends first, it never settles and
// every later request awaiting it fails. Concurrent first calls each read the
// setting, and getOrCreateSetting gives them all the same stored value.
const authSecretCache = new WeakMap<Env, string>();
const encryptionKeyCache = new WeakMap<Env, string>();

async function memoize(
  cache: WeakMap<Env, string>,
  env: Env,
  resolve: () => Promise<string>,
): Promise<string> {
  const cached = cache.get(env);
  if (cached !== undefined) return cached;
  const value = await resolve();
  cache.set(env, value);
  return value;
}

/** Better Auth session-signing secret. */
export function getAuthSecret(env: Env): Promise<string> {
  return memoize(authSecretCache, env, () =>
    getOrCreateSetting(env, "app.better_auth_secret", () =>
      toBase64(randomBytes(32)),
    ),
  );
}

/** Envelope-encryption master key (KEK) for tenant credentials. */
export function getEncryptionKey(env: Env): Promise<string> {
  return memoize(encryptionKeyCache, env, () =>
    getOrCreateSetting(env, "app.encryption_key", () =>
      toBase64(randomBytes(32)),
    ),
  );
}

/** Persist new runtime secrets; no-op when already present. */
export async function ensureSecrets(env: Env): Promise<void> {
  await getAuthSecret(env);
  await getEncryptionKey(env);
}
