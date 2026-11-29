import { alertsRouter } from "./api/alerts";
import { auditRouter } from "./api/audit";
import { bootstrapRouter } from "./api/bootstrap";
import { emailAdminRouter } from "./api/email-admin";
import { healthRouter } from "./api/health";
import { keysRouter } from "./api/keys";
import { liveRouter } from "./api/live";
import { metricsRouter } from "./api/metrics";
import { playgroundRouter } from "./api/playground";
import { powerRouter } from "./api/power";
import { providerConfigRouter } from "./api/provider-config";
import { queuesRouter } from "./api/queues";
import { teamRouter } from "./api/team";
import { tenantRouter } from "./api/tenant";
import { usageRouter } from "./api/usage";
import { getAuthFor } from "./auth/setup";
import { ensureBootstrapped } from "./bootstrap";
import {
  apiKeyAuthMiddleware,
  sessionAuthMiddleware,
} from "./middlewares/auth-required";
import { requireAdmin, requireOrgMember } from "./middlewares/rbac";
import {
  tenantPrefixGuardMiddleware,
  tenantPrefixMiddleware,
} from "./middlewares/tenant-prefix";
import { chatCompletionsV2 } from "./requests/chat_completions_v2";
import { embeddingsV2 } from "./requests/embeddings_v2";
import { imageGenerationsV2 } from "./requests/image_generations_v2";
import { modelsV2 } from "./requests/models_v2";
import {
  audioSpeechV2,
  audioTranscriptionsV2,
  imageEditsV2,
  systemoneV2,
} from "./requests/vpc_passthrough_v2";
import { AppVariables } from "./types";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";

export type AppBindings = { Bindings: Env; Variables: AppVariables };

/** Mutating admin routes require owner/admin; reads allow any org member. */
const adminWriteGuard = createMiddleware<AppBindings>((c, next) => {
  if (["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method)) {
    return requireAdmin()(c, next);
  }
  return next();
});

export function createApp(): Hono<AppBindings> {
  const app = new Hono<AppBindings>();

  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: { message: "Internal server error" } }, 500);
  });
  app.notFound((c) => c.json({ error: { message: "Not found" } }, 404));

  // Self-serve bootstrap: generate runtime secrets + seed the default admin
  // on first boot, before any auth/session handling needs them.
  app.use("/api/bootstrap/*", async (c, next) => {
    await ensureBootstrapped(c.env);
    await next();
  });
  app.route("/api/bootstrap", bootstrapRouter);

  // Better Auth (content-auth): /api/auth/*
  app.use("/api/auth/*", async (c, next) => {
    await ensureBootstrapped(c.env);
    await next();
  });
  app.all("/api/auth/*", async (c) => {
    const auth = await getAuthFor(c.env, new URL(c.req.raw.url).origin);
    return auth.handler(c.req.raw);
  });

  // Admin control plane (Phase 2.1): provider credentials + API keys.
  // Session-authenticated; mutating routes are owner/admin, reads are member+.
  app.use(
    "/api/providers/*",
    sessionAuthMiddleware,
    requireOrgMember,
    adminWriteGuard,
  );
  app.use(
    "/api/keys/*",
    sessionAuthMiddleware,
    requireOrgMember,
    adminWriteGuard,
  );
  app.route("/api/providers", providerConfigRouter);
  app.route("/api/keys", keysRouter);
  // [fork] W23: the playground issues itself a key, so it is admin-only like
  // key creation.
  app.use(
    "/api/playground/*",
    sessionAuthMiddleware,
    requireOrgMember,
    requireAdmin(),
  );
  app.route("/api/playground", playgroundRouter);

  // Team management (Phase 2.3): members + invitations. Reads are member+;
  // mutations are owner/admin via adminWriteGuard; owner-only transfers are
  // enforced inside teamRouter.
  app.use(
    "/api/team/*",
    sessionAuthMiddleware,
    requireOrgMember,
    adminWriteGuard,
  );
  app.route("/api/team", teamRouter);

  // Email admin control plane (Phase 2.2): templates, settings, logs.
  app.use(
    "/api/email/*",
    sessionAuthMiddleware,
    requireOrgMember,
    requireAdmin(),
  );
  app.route("/api/email", emailAdminRouter);

  // Alerting (Phase 5.3): config, test delivery, event history. Reads are
  // member+, config writes are owner/admin via adminWriteGuard.
  app.use(
    "/api/alerts/*",
    sessionAuthMiddleware,
    requireOrgMember,
    adminWriteGuard,
  );
  app.route("/api/alerts", alertsRouter);

  // Metrics + usage (Phase 3.1/3.3): reads for any org member, limit
  // updates are owner/admin via adminWriteGuard.
  app.use("/api/metrics/*", sessionAuthMiddleware, requireOrgMember);
  app.use(
    "/api/usage/*",
    sessionAuthMiddleware,
    requireOrgMember,
    adminWriteGuard,
  );
  app.route("/api/metrics", metricsRouter);
  app.route("/api/usage", usageRouter);

  // [fork] W7: upstream (box) health, readable by any org member.
  app.use("/api/health/*", sessionAuthMiddleware, requireOrgMember);
  app.route("/api/health", healthRouter);

  // [fork] W11: live box metrics (Live page), readable by any org member.
  app.use("/api/live", sessionAuthMiddleware, requireOrgMember);
  app.use("/api/live/*", sessionAuthMiddleware, requireOrgMember);
  app.route("/api/live", liveRouter);

  // [fork] W13: box electricity cost (Power page). Reads member+, settings
  // writes owner/admin (adminWriteGuard here, requireAdmin in the router).
  app.use(
    "/api/power",
    sessionAuthMiddleware,
    requireOrgMember,
    adminWriteGuard,
  );
  app.use(
    "/api/power/*",
    sessionAuthMiddleware,
    requireOrgMember,
    adminWriteGuard,
  );
  app.route("/api/power", powerRouter);

  // [fork] W31: gateway queues (Queues page). Reads member+, writes owner/admin
  // (adminWriteGuard here, requireAdmin in the router).
  app.use(
    "/api/queues",
    sessionAuthMiddleware,
    requireOrgMember,
    adminWriteGuard,
  );
  app.use(
    "/api/queues/*",
    sessionAuthMiddleware,
    requireOrgMember,
    adminWriteGuard,
  );
  app.route("/api/queues", queuesRouter);

  // [fork] W24: the tenant's audit log (Audit page), owner/admin only.
  app.use(
    "/api/audit",
    sessionAuthMiddleware,
    requireOrgMember,
    requireAdmin(),
  );
  app.use(
    "/api/audit/*",
    sessionAuthMiddleware,
    requireOrgMember,
    requireAdmin(),
  );
  app.route("/api/audit", auditRouter);

  // Tenant URL prefix (base URL) management: reads are member+, writes admin.
  app.use(
    "/api/tenant/*",
    sessionAuthMiddleware,
    requireOrgMember,
    adminWriteGuard,
  );
  app.route("/api/tenant", tenantRouter);

  // Tenant Open LLM Proxy — OpenAI-compatible endpoints (Phase 1 acceptance).
  // Authenticated with tenant programmatic API keys (api_keys table). Each
  // endpoint accepts an optional leading tenant URL prefix (`/proxy_xxx/v1/...`).
  const chatCompletions = (c: import("hono").Context<AppBindings>) => {
    const apiKeyAuth = c.get("apiKeyAuth")!;
    return chatCompletionsV2({
      request: c.req.raw,
      env: c.env,
      apiKeyAuth,
      ctx: c.executionCtx,
    });
  };
  const listModels = (c: import("hono").Context<AppBindings>) => {
    return modelsV2({
      env: c.env,
      apiKeyAuth: c.get("apiKeyAuth")!,
    });
  };

  const embeddings = (c: import("hono").Context<AppBindings>) =>
    embeddingsV2({
      request: c.req.raw,
      env: c.env,
      apiKeyAuth: c.get("apiKeyAuth")!,
      ctx: c.executionCtx, // [fork] W17
    });

  app.post(
    "/v1/chat/completions",
    tenantPrefixMiddleware,
    apiKeyAuthMiddleware,
    tenantPrefixGuardMiddleware,
    chatCompletions,
  );
  app.post(
    "/:tenantPrefix/v1/chat/completions",
    tenantPrefixMiddleware,
    apiKeyAuthMiddleware,
    tenantPrefixGuardMiddleware,
    chatCompletions,
  );
  app.post(
    "/chat/completions",
    tenantPrefixMiddleware,
    apiKeyAuthMiddleware,
    tenantPrefixGuardMiddleware,
    chatCompletions,
  );
  app.post(
    "/:tenantPrefix/chat/completions",
    tenantPrefixMiddleware,
    apiKeyAuthMiddleware,
    tenantPrefixGuardMiddleware,
    chatCompletions,
  );
  app.post(
    "/v1/embeddings",
    tenantPrefixMiddleware,
    apiKeyAuthMiddleware,
    tenantPrefixGuardMiddleware,
    embeddings,
  );
  app.post(
    "/:tenantPrefix/v1/embeddings",
    tenantPrefixMiddleware,
    apiKeyAuthMiddleware,
    tenantPrefixGuardMiddleware,
    embeddings,
  );
  app.post(
    "/embeddings",
    tenantPrefixMiddleware,
    apiKeyAuthMiddleware,
    tenantPrefixGuardMiddleware,
    embeddings,
  );
  app.post(
    "/:tenantPrefix/embeddings",
    tenantPrefixMiddleware,
    apiKeyAuthMiddleware,
    tenantPrefixGuardMiddleware,
    embeddings,
  );

  // [fork] W15: OpenAI-compatible image generations.
  const imageGenerations = (c: import("hono").Context<AppBindings>) =>
    imageGenerationsV2({
      request: c.req.raw,
      env: c.env,
      apiKeyAuth: c.get("apiKeyAuth")!,
      ctx: c.executionCtx,
    });
  for (const path of [
    "/v1/images/generations",
    "/:tenantPrefix/v1/images/generations",
    "/images/generations",
    "/:tenantPrefix/images/generations",
  ]) {
    app.post(
      path,
      tenantPrefixMiddleware,
      apiKeyAuthMiddleware,
      tenantPrefixGuardMiddleware,
      imageGenerations,
    );
  }

  // [fork] W20: passthrough routes to self-hosted vpc providers.
  for (const [route, handler] of [
    ["images/edits", imageEditsV2],
    ["audio/transcriptions", audioTranscriptionsV2],
    ["audio/speech", audioSpeechV2],
    ["systemone", systemoneV2],
  ] as const) {
    const serve = (c: import("hono").Context<AppBindings>) =>
      handler({
        request: c.req.raw,
        env: c.env,
        apiKeyAuth: c.get("apiKeyAuth")!,
        ctx: c.executionCtx,
      });
    for (const path of [`/v1/${route}`, `/:tenantPrefix/v1/${route}`]) {
      app.post(
        path,
        tenantPrefixMiddleware,
        apiKeyAuthMiddleware,
        tenantPrefixGuardMiddleware,
        serve,
      );
    }
  }

  app.get(
    "/v1/models",
    tenantPrefixMiddleware,
    apiKeyAuthMiddleware,
    tenantPrefixGuardMiddleware,
    listModels,
  );
  app.get(
    "/:tenantPrefix/v1/models",
    tenantPrefixMiddleware,
    apiKeyAuthMiddleware,
    tenantPrefixGuardMiddleware,
    listModels,
  );
  app.get(
    "/models",
    tenantPrefixMiddleware,
    apiKeyAuthMiddleware,
    tenantPrefixGuardMiddleware,
    listModels,
  );
  app.get(
    "/:tenantPrefix/models",
    tenantPrefixMiddleware,
    apiKeyAuthMiddleware,
    tenantPrefixGuardMiddleware,
    listModels,
  );

  return app;
}
