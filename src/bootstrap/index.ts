import { seedTemplates } from "../email/templates";
import {
  clearMustChangePassword,
  ensureInitialAdmin,
  getInitialAdmin,
  InitialAdminInfo,
} from "./admin";
import { ensureSecrets } from "./secrets";

// [fork] W33: marks finished bootstraps; never share a pending promise between
// requests (see secrets.ts).
const bootstrapped = new WeakSet<Env>();

/**
 * One-time self-serve initialization for a fresh deployment:
 * 1. Generate + persist runtime secrets (auth secret, encryption key).
 * 2. Seed the default admin account + organization.
 * 3. Seed default system email templates.
 *
 * Skipped once it has succeeded in this isolate. Until then every request runs
 * it; each step is safe under concurrent first requests.
 */
export async function ensureBootstrapped(env: Env): Promise<void> {
  if (bootstrapped.has(env)) return;
  await doBootstrap(env);
  bootstrapped.add(env);
}

async function doBootstrap(env: Env): Promise<void> {
  await ensureSecrets(env);
  await ensureInitialAdmin(env);

  try {
    await seedTemplates(env);
  } catch (error) {
    console.error(
      "[Bootstrap] Failed to seed email templates - email features may not work:",
      error,
    );
    // Don't throw - allow app to start even if email seeding fails
  }
}

export interface BootstrapStatus {
  initialized: boolean;
  initialAdmin: InitialAdminInfo | undefined;
  defaultCredentials: { email: string; password: string } | undefined;
  /** Repository shown on the landing page (configurable, sensible default). */
  githubRepoUrl: string;
}

/** Default repository used when the `GITHUB_REPO_URL` var is not set. */
export const DEFAULT_GITHUB_REPO_URL =
  "https://github.com/A2ARegistry/open-llm-proxy";

/** Current bootstrap state, shown to unauthenticated visitors on the login page. */
export async function bootstrapStatus(env: Env): Promise<BootstrapStatus> {
  const initialAdmin = await getInitialAdmin(env);
  const githubRepoUrl =
    (env as { GITHUB_REPO_URL?: string }).GITHUB_REPO_URL?.trim().replace(
      /\/+$/,
      "",
    ) || DEFAULT_GITHUB_REPO_URL;
  return {
    initialized: Boolean(initialAdmin),
    initialAdmin,
    defaultCredentials: initialAdmin?.mustChangePassword
      ? {
          email: (env as any).INITIAL_ADMIN_EMAIL || initialAdmin.email,
          password: (env as any).INITIAL_ADMIN_PASSWORD || "AwesomeProxy!!",
        }
      : undefined,
    githubRepoUrl,
  };
}

export { clearMustChangePassword };

export type { InitialAdminInfo };
