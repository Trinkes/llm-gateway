import { AppAuth } from "./auth/setup";
import { TenantSettings } from "./db/tenant";
import type { Priority } from "./queue/priority";

export interface ApiKeyScopes {
  providers?: string[];
  models?: string[];
  spendCapUsd?: number;
  ipAllowlist?: string[];
  /** Optional: bind the key to a single provider (bare model ids use it). */
  defaultProvider?: string;
  // [fork] W31: default and maximum call priority; missing means normal.
  priority?: Priority;
}

export interface ApiKeyAuth {
  keyId: string;
  organizationId: string;
  name: string;
  scopes: ApiKeyScopes;
  keyPrefix: string;
  spendDisabledUntil: number | null;
}

export interface SessionAuth {
  userId: string;
  sessionId: string;
  organizationId: string | null;
  role: string | null;
  email: string;
  expiresAt: number;
}

export interface AppBindings {
  Bindings: Env;
  Variables: AppVariables;
}

export interface AppVariables {
  auth?: AppAuth;
  session?: SessionAuth;
  apiKeyAuth?: ApiKeyAuth;
  tenantSettings?: TenantSettings;
  requestId?: string;
  /** Org resolved from a leading tenant URL prefix (null when absent). */
  urlPrefixOrgId?: string | null;
}
