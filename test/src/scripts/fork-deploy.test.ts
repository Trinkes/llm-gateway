// [fork] W9: deploy-time options for VPC services, routes and pricing.
import {
  applyForkOptions,
  forkOptionsFromEnv,
  zeroPriceSql,
} from "../../../scripts/fork-deploy.mjs";
import wranglerConfig from "../../../wrangler.jsonc?raw";
import { describe, expect, it } from "vitest";

const SERVICE_ID = "0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";

function prod() {
  return {
    vars: { VPC_BINDINGS: "", LOG_LEVEL: "info" },
    workers_dev: true,
    preview_urls: false,
  } as Record<string, unknown> & { vars: Record<string, string> };
}

describe("applyForkOptions", () => {
  it("leaves the config untouched without fork options", () => {
    const p = prod();
    const out = applyForkOptions(p, {});
    expect(p).toEqual(prod());
    expect(out.warnings).toEqual([]);
  });

  it("injects VPC services and the org-scoped allowlist", () => {
    const p = prod();
    const out = applyForkOptions(p, {
      vpcServiceIds: [`HALOGEN=${SERVICE_ID}`],
      vpcAllow: ["HALOGEN=org_abc|org_def"],
    });
    expect(p.vpc_services).toEqual([
      { binding: "HALOGEN", service_id: SERVICE_ID, remote: true },
    ]);
    expect(p.vars.VPC_BINDINGS).toBe("HALOGEN:org_abc|org_def");
    expect(out.warnings).toEqual([]);
  });

  it("warns and allows nobody when a service has no --vpc-allow", () => {
    const p = prod();
    const out = applyForkOptions(p, {
      vpcServiceIds: [`HALOGEN=${SERVICE_ID}`],
    });
    expect(p.vars.VPC_BINDINGS).toBe("HALOGEN");
    expect(out.warnings[0]).toContain("HALOGEN");
  });

  it("accepts * to allow every organization", () => {
    const p = prod();
    applyForkOptions(p, {
      vpcServiceIds: [`HALOGEN=${SERVICE_ID}`],
      vpcAllow: ["HALOGEN=*"],
    });
    expect(p.vars.VPC_BINDINGS).toBe("HALOGEN:*");
  });

  it.each([
    [{ vpcServiceIds: ["halogen=" + SERVICE_ID] }, "binding name"],
    [{ vpcServiceIds: ["HALOGEN=not-a-uuid"] }, "service id"],
    [{ vpcServiceIds: ["HALOGEN"] }, "NAME=ID"],
    [
      { vpcServiceIds: [`HALOGEN=${SERVICE_ID}`, `HALOGEN=${SERVICE_ID}`] },
      "twice",
    ],
    [
      { vpcServiceIds: [`HALOGEN=${SERVICE_ID}`], vpcAllow: ["OTHER=org_a"] },
      "unknown VPC service",
    ],
    [
      {
        vpcServiceIds: [`HALOGEN=${SERVICE_ID}`],
        vpcAllow: ["HALOGEN=org a"],
      },
      "organization id",
    ],
    [
      {
        vpcServiceIds: [`HALOGEN=${SERVICE_ID}`],
        vpcAllow: ["HALOGEN=org_a,OTHER:*"],
      },
      "organization id",
    ],
  ])("rejects %j", (options, message) => {
    expect(() => applyForkOptions(prod(), options)).toThrow(message);
  });

  it("routes a custom domain and turns off workers.dev and previews", () => {
    const p = prod();
    applyForkOptions(p, { customDomain: "api.example.com" });
    expect(p.routes).toEqual([
      { pattern: "api.example.com", custom_domain: true },
    ]);
    expect(p.workers_dev).toBe(false);
    expect(p.preview_urls).toBe(false);
  });

  it.each(["https://api.example.com", "api.example.com/*", "localhost"])(
    "rejects custom domain %s",
    (customDomain) => {
      expect(() => applyForkOptions(prod(), { customDomain })).toThrow(
        "custom domain",
      );
    },
  );
});

describe("zeroPriceSql", () => {
  it("prices every model of a provider at zero", () => {
    expect(zeroPriceSql("local-m5")).toBe(
      "INSERT OR REPLACE INTO model_pricing (provider, model, input_per_1m, output_per_1m, cache_read_per_1m, cache_write_per_1m) VALUES ('local-m5', '*', 0, 0, 0, 0);",
    );
  });

  it.each(["Local", "x'; DROP TABLE users; --", ""])(
    "rejects provider id %j",
    (provider) => {
      expect(() => zeroPriceSql(provider)).toThrow("provider id");
    },
  );
});

describe("forkOptionsFromEnv", () => {
  const EMPTY_FLAGS = {
    "vpc-service-id": undefined,
    "vpc-allow": undefined,
    "custom-domain": undefined,
    "zero-price-provider": undefined,
    "host-metrics": undefined,
    "vpc-health-path": undefined,
  };

  it("returns no options when neither flags nor env are set", () => {
    expect(forkOptionsFromEnv(EMPTY_FLAGS, {})).toEqual({
      vpcServiceIds: [],
      vpcAllow: [],
      customDomain: undefined,
      zeroPriceProviders: [],
      hostMetrics: [],
      vpcHealthPaths: [],
    });
  });

  it("reads comma-separated lists and the domain from env", () => {
    const out = forkOptionsFromEnv(EMPTY_FLAGS, {
      VPC_SERVICE_IDS: `HALOGEN=${SERVICE_ID}, OTHER=${SERVICE_ID}`,
      VPC_ALLOW: "HALOGEN=org_a|org_b,OTHER=*",
      CUSTOM_DOMAIN: " api.example.com ",
      ZERO_PRICE_PROVIDERS: "local-m5,,other",
      HOST_METRICS: "BOXSTATS=org_a, OTHER=*",
      VPC_HEALTH_PATHS: "OTHER=/v1/models",
    });
    expect(out).toEqual({
      vpcServiceIds: [`HALOGEN=${SERVICE_ID}`, `OTHER=${SERVICE_ID}`],
      vpcAllow: ["HALOGEN=org_a|org_b", "OTHER=*"],
      customDomain: "api.example.com",
      zeroPriceProviders: ["local-m5", "other"],
      hostMetrics: ["BOXSTATS=org_a", "OTHER=*"],
      vpcHealthPaths: ["OTHER=/v1/models"],
    });
  });

  it("prefers flags over env, per option", () => {
    const out = forkOptionsFromEnv(
      {
        ...EMPTY_FLAGS,
        "custom-domain": "flag.example.com",
        "zero-price-provider": ["flag-provider"],
      },
      {
        CUSTOM_DOMAIN: "env.example.com",
        ZERO_PRICE_PROVIDERS: "env-provider",
        VPC_ALLOW: "HALOGEN=org_env",
      },
    );
    expect(out.customDomain).toBe("flag.example.com");
    expect(out.zeroPriceProviders).toEqual(["flag-provider"]);
    expect(out.vpcAllow).toEqual(["HALOGEN=org_env"]);
  });

  it("treats a blank CUSTOM_DOMAIN as unset", () => {
    expect(
      forkOptionsFromEnv(EMPTY_FLAGS, { CUSTOM_DOMAIN: "  " }).customDomain,
    ).toBeUndefined();
  });
});

// [fork] W11: host metrics bindings for the live monitor.
describe("applyForkOptions host metrics", () => {
  it("host-metrics services go to HOST_METRICS_BINDINGS, not VPC_BINDINGS", () => {
    const p = prod();
    const out = applyForkOptions(p, {
      vpcServiceIds: [`HALOGEN=${SERVICE_ID}`, `BOXSTATS=${SERVICE_ID}`],
      vpcAllow: ["HALOGEN=org_1"],
      hostMetrics: ["BOXSTATS=org_1"],
    });
    expect(p.vpc_services).toEqual([
      { binding: "HALOGEN", service_id: SERVICE_ID, remote: true },
      { binding: "BOXSTATS", service_id: SERVICE_ID, remote: true },
    ]);
    expect(p.vars.VPC_BINDINGS).toBe("HALOGEN:org_1");
    expect(p.vars.HOST_METRICS_BINDINGS).toBe("BOXSTATS:org_1");
    expect(out.warnings).toEqual([]);
  });

  it("rejects --host-metrics for an unbound service", () => {
    expect(() =>
      applyForkOptions(prod(), {
        vpcServiceIds: [`HALOGEN=${SERVICE_ID}`],
        hostMetrics: ["BOXSTATS=org_1"],
      }),
    ).toThrow(/BOXSTATS/);
  });

  it("rejects a name in both --vpc-allow and --host-metrics", () => {
    expect(() =>
      applyForkOptions(prod(), {
        vpcServiceIds: [`BOXSTATS=${SERVICE_ID}`],
        vpcAllow: ["BOXSTATS=org_1"],
        hostMetrics: ["BOXSTATS=org_1"],
      }),
    ).toThrow(/BOXSTATS/);
  });

  it("rejects an invalid organization id", () => {
    expect(() =>
      applyForkOptions(prod(), {
        vpcServiceIds: [`BOXSTATS=${SERVICE_ID}`],
        hostMetrics: ["BOXSTATS=org 1"],
      }),
    ).toThrow(/--host-metrics/);
  });

  it("forkOptionsFromEnv prefers the --host-metrics flag over HOST_METRICS", () => {
    const out = forkOptionsFromEnv(
      { "host-metrics": ["BOXSTATS=org_flag"] },
      { HOST_METRICS: "BOXSTATS=org_env" },
    );
    expect(out.hostMetrics).toEqual(["BOXSTATS=org_flag"]);
  });
});

// [fork] W15: per-binding health probe path.
describe("applyForkOptions vpc health paths", () => {
  it("writes VPC_HEALTH_PATHS for bound provider services", () => {
    const p = prod();
    applyForkOptions(p, {
      vpcServiceIds: [`HALOGEN=${SERVICE_ID}`, `IMAGEGEN=${SERVICE_ID}`],
      vpcAllow: ["HALOGEN=org_1", "IMAGEGEN=org_1"],
      vpcHealthPaths: ["IMAGEGEN=/v1/models"],
    });
    expect(p.vars.VPC_BINDINGS).toBe("HALOGEN:org_1,IMAGEGEN:org_1");
    expect(p.vars.VPC_HEALTH_PATHS).toBe("IMAGEGEN:/v1/models");
  });

  it("leaves VPC_HEALTH_PATHS unset without the option", () => {
    const p = prod();
    applyForkOptions(p, {
      vpcServiceIds: [`HALOGEN=${SERVICE_ID}`],
      vpcAllow: ["HALOGEN=org_1"],
    });
    expect(p.vars.VPC_HEALTH_PATHS).toBeUndefined();
  });

  it.each([
    ["an unbound service", "NOPE=/v1/models"],
    ["a host metrics service", "BOXSTATS=/metrics"],
    ["a relative path", "IMAGEGEN=v1/models"],
    ["a path with ..", "IMAGEGEN=/v1/../admin"],
    ["a query", "IMAGEGEN=/v1/models?x=1"],
    ["a missing path", "IMAGEGEN"],
  ])("rejects %s", (_, entry) => {
    expect(() =>
      applyForkOptions(prod(), {
        vpcServiceIds: [`IMAGEGEN=${SERVICE_ID}`, `BOXSTATS=${SERVICE_ID}`],
        vpcAllow: ["IMAGEGEN=org_1"],
        hostMetrics: ["BOXSTATS=org_1"],
        vpcHealthPaths: [entry],
      }),
    ).toThrow(/--vpc-health-path/);
  });

  it("forkOptionsFromEnv prefers the --vpc-health-path flag", () => {
    const out = forkOptionsFromEnv(
      { "vpc-health-path": ["IMAGEGEN=/a"] },
      { VPC_HEALTH_PATHS: "IMAGEGEN=/b" },
    );
    expect(out.vpcHealthPaths).toEqual(["IMAGEGEN=/a"]);
  });
});

// [fork] W31: production declares its own Durable Objects; a missing one is
// dropped from the deploy without an error.
describe("Durable Objects in wrangler.jsonc", () => {
  function config() {
    // Strings are matched first, so a URL's "//" is kept.
    const json = wranglerConfig.replace(
      /("(?:[^"\\]|\\.)*")|\/\/.*$/gm,
      (_, text?: string) => text ?? "",
    );
    return JSON.parse(json);
  }

  it("has the same bindings and migrations in both sections", () => {
    const { durable_objects, migrations, env } = config();
    expect(env.production.durable_objects).toEqual(durable_objects);
    expect(env.production.migrations).toEqual(migrations);
    expect(durable_objects.bindings).toContainEqual({
      name: "REQUEST_SCHEDULER",
      class_name: "RequestScheduler",
    });
    expect(migrations.at(-1)).toEqual({
      tag: "v2.2",
      new_sqlite_classes: ["RequestScheduler"],
    });
  });

  it("keeps them in the generated deploy config", () => {
    const source = config();
    // What deploy-production.mjs does before it writes the config.
    const cfg = config();
    applyForkOptions(cfg.env.production, {
      vpcServiceIds: [`BACKEND=${SERVICE_ID}`, `HOST_STATS=${SERVICE_ID}`],
      vpcAllow: ["BACKEND=org_1"],
      customDomain: "api.example.com",
      hostMetrics: ["HOST_STATS=org_1"],
      vpcHealthPaths: ["BACKEND=/v1/models"],
    });
    const generated = JSON.parse(JSON.stringify(cfg)).env.production;
    expect(generated.durable_objects).toEqual(source.durable_objects);
    expect(generated.migrations).toEqual(source.migrations);
  });
});
