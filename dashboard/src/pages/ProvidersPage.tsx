import {
  Badge,
  Button,
  Card,
  ConfirmModal,
  EmptyState,
  Input,
  Label,
  Modal,
  Select,
  Spinner,
} from "../components/ui";
import {
  apiGet,
  apiSend,
  CatalogProvider,
  ProviderTestResult,
  ProviderTestDetails,
  ProviderView,
} from "../lib/api";
import { fmtDate } from "../lib/format";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Boxes,
  CheckCircle2,
  Loader2,
  Plus,
  Power,
  Sparkles,
  Trash2,
  Wifi,
  XCircle,
} from "lucide-react";
import { useMemo, useState } from "react";

const KEY_MASK = "••••••••••••";

const PROVIDER_CATALOG: { id: string; name: string; needsKey: boolean }[] = [
  { id: "openai", name: "OpenAI", needsKey: true },
  { id: "anthropic", name: "Anthropic", needsKey: true },
  {
    id: "google-ai-studio",
    name: "Google AI Studio (Gemini API)",
    needsKey: true,
  },
  { id: "google-vertex", name: "Google Vertex AI", needsKey: true },
  {
    id: "cloudflare-workers-ai",
    name: "Cloudflare Workers AI",
    needsKey: true,
  },
  { id: "deepseek", name: "DeepSeek", needsKey: true },
  { id: "mistral", name: "Mistral", needsKey: true },
  { id: "groq", name: "Groq", needsKey: true },
  { id: "grok", name: "xAI (Grok)", needsKey: true },
  { id: "cerebras", name: "Cerebras", needsKey: true },
  { id: "openrouter", name: "OpenRouter", needsKey: true },
  { id: "huggingface", name: "HuggingFace", needsKey: true },
  { id: "ollama", name: "Ollama", needsKey: false },
  { id: "cohere", name: "Cohere", needsKey: true },
  { id: "perplexity-ai", name: "Perplexity AI", needsKey: true },
  { id: "custom", name: "Custom OpenAI-compatible", needsKey: true },
];

const CUSTOM_PRESETS: { name: string; id: string; baseUrl: string }[] = [
  { name: "Ollama", id: "ollama", baseUrl: "http://localhost:11434/v1" },
  { name: "LM Studio", id: "lm-studio", baseUrl: "http://localhost:1234/v1" },
  { name: "vLLM", id: "vllm", baseUrl: "http://localhost:8000/v1" },
  {
    name: "Together AI",
    id: "together-ai",
    baseUrl: "https://api.together.xyz/v1",
  },
];

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function ProvidersPage() {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<{
    provider: string;
    name: string;
    settings?: Record<string, unknown>;
    defaultModel?: string | null;
    keyCount?: number;
  } | null>(null);
  const [adding, setAdding] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ProviderView | null>(null);

  const providers = useQuery({
    queryKey: ["providers"],
    queryFn: () => apiGet<{ providers: ProviderView[] }>("/api/providers"),
  });

  const catalog = useQuery({
    queryKey: ["providers-catalog"],
    queryFn: () =>
      apiGet<{ providers: CatalogProvider[] }>("/api/providers/catalog"),
  });

  const catalogById = useMemo(
    () =>
      new Map<string, CatalogProvider>(
        (catalog.data?.providers ?? []).map((p) => [p.provider, p]),
      ),
    [catalog.data],
  );

  const toggle = useMutation({
    mutationFn: (p: ProviderView) =>
      apiSend<ProviderView>("PUT", `/api/providers/${p.provider}`, {
        enabled: !p.enabled,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["providers"] }),
  });

  const remove = useMutation({
    mutationFn: (provider: string) =>
      apiSend("DELETE", `/api/providers/${provider}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["providers"] }),
  });

  const [testing, setTesting] = useState<{
    provider: string;
    result?: ProviderTestResult;
  } | null>(null);

  const runTest = async (provider: string, keys?: string[]) => {
    setTesting({ provider });
    try {
      const result = await apiSend<ProviderTestResult>(
        "POST",
        `/api/providers/${provider}/test`,
        keys ? { keys } : {},
      );
      setTesting({ provider, result });
    } catch (err) {
      setTesting({
        provider,
        result: { ok: false, error: (err as Error).message },
      });
    }
  };

  if (providers.isLoading) return <Spinner label="Loading providers…" />;
  if (providers.error)
    return (
      <EmptyState
        title="Could not load providers"
        description={providers.error.message}
      />
    );

  const list = providers.data?.providers ?? [];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-gray-900">Providers</h1>
          <p className="text-sm text-gray-500">
            Upstream LLM backends your API keys are routed to.
          </p>
        </div>
        <Button onClick={() => setAdding(true)}>
          <Plus size={15} /> Add provider
        </Button>
      </div>

      {list.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Boxes size={36} />}
            title="No providers configured"
            description="Add your first upstream provider to start routing traffic."
            action={
              <Button onClick={() => setAdding(true)}>Add provider</Button>
            }
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {list.map((p) => (
            <Card
              key={p.provider}
              title={p.name}
              subtitle={p.provider}
              actions={
                <div className="flex flex-wrap items-center justify-end gap-2 pl-3">
                  <Badge tone={p.enabled ? "green" : "gray"}>
                    {p.enabled ? "Enabled" : "Disabled"}
                  </Badge>
                  {p.settings?.trace === true && (
                    <Badge tone="amber">TRACE</Badge>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    loading={
                      toggle.isPending &&
                      toggle.variables?.provider === p.provider
                    }
                    onClick={() => toggle.mutate(p)}
                  >
                    <Power size={13} /> {p.enabled ? "Disable" : "Enable"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => runTest(p.provider)}
                  >
                    <Wifi size={13} /> Test
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      setEditing({
                        provider: p.provider,
                        name: p.name,
                        settings: p.settings,
                        defaultModel: p.defaultModel,
                        keyCount: p.keyCount,
                      })
                    }
                  >
                    Configure
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setDeleteTarget(p)}
                  >
                    <Trash2 size={13} className="text-red-500" />
                  </Button>
                </div>
              }
            >
              <div className="grid grid-cols-3 gap-3 text-sm">
                <div>
                  <p className="text-xs text-gray-400">Mode</p>
                  <p className="font-medium">{p.mode}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-400">Keys</p>
                  <p className="font-medium">{p.keyCount}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-400">Updated</p>
                  <p className="font-medium">{fmtDate(p.updatedAt)}</p>
                </div>
              </div>
              {p.provider === "google-vertex" && (
                <p className="mt-3 text-xs text-gray-500">
                  {String(p.settings.authMode ?? "—")}
                  {p.settings.projectId
                    ? ` · ${String(p.settings.projectId)}`
                    : ""}
                  {p.settings.location
                    ? ` · ${String(p.settings.location)}`
                    : ""}
                </p>
              )}
              {testing?.provider === p.provider && (
                <TestResultNote testing={testing} />
              )}
            </Card>
          ))}
        </div>
      )}

      {adding && (
        <ProviderFormModal
          provider={null}
          catalogById={catalogById}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            qc.invalidateQueries({ queryKey: ["providers"] });
          }}
        />
      )}
      {editing && (
        <ProviderFormModal
          provider={editing.provider}
          initialSettings={editing.settings}
          catalogById={catalogById}
          initialDefaultModel={editing.defaultModel}
          initialKeyCount={editing.keyCount}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            qc.invalidateQueries({ queryKey: ["providers"] });
          }}
        />
      )}

      <ConfirmModal
        open={deleteTarget != null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) {
            remove.mutate(deleteTarget.provider);
            setDeleteTarget(null);
          }
        }}
        title={`Remove ${deleteTarget?.name ?? "provider"}?`}
        confirmLabel="Remove Provider"
        tone="danger"
        message={
          <p>
            Are you sure you want to remove{" "}
            <strong>{deleteTarget?.name}</strong>? Its credentials will be
            permanently deleted and requests targeting this provider will fail.
          </p>
        }
      />
    </div>
  );
}

function TestResultNote({
  testing,
}: {
  testing: { provider: string; result?: ProviderTestResult };
}) {
  if (!testing.result) {
    return (
      <p className="mt-3 flex items-center gap-1 text-xs text-gray-400">
        <Loader2 size={12} className="animate-spin" /> Testing connection…
      </p>
    );
  }
  const r = testing.result;
  return (
    <div className="mt-3">
      <p
        className={`flex items-start gap-1 text-xs ${r.ok ? "text-green-600" : "text-red-600"}`}
      >
        {r.ok ? (
          <CheckCircle2 size={13} className="mt-0.5 shrink-0" />
        ) : (
          <XCircle size={13} className="mt-0.5 shrink-0" />
        )}
        <span>
          {r.ok
            ? `Connection OK${r.modelCount != null ? ` — ${r.modelCount} models available` : ""}`
            : `Connection failed${r.status ? ` (HTTP ${r.status})` : ""}${r.error ? `: ${r.error}` : ""}`}
        </span>
      </p>
      <TestResultDiagnostics details={r.details} />
    </div>
  );
}

function TestResultDiagnostics({
  details,
}: {
  details?: ProviderTestDetails | null;
}) {
  if (!details) return null;
  const rows: [string, string][] = [
    ["Provider", details.provider],
    ["Method", details.method ?? "-"],
    ["Endpoint", details.endpoint ?? "-"],
    ["Key", details.keyHint ?? "-"],
    ["Auth header", details.authHeader ?? "-"],
    [
      "Status",
      details.responseStatus != null ? String(details.responseStatus) : "-",
    ],
    ["Latency", details.latencyMs != null ? `${details.latencyMs}ms` : "-"],
    ["Models", details.modelCount != null ? String(details.modelCount) : "-"],
  ];
  return (
    <details className="mt-2 text-[11px] text-gray-500">
      <summary className="cursor-pointer select-none">Diagnostics</summary>
      <dl className="mt-1 space-y-0.5">
        {rows.map(([k, v]) => (
          <div key={k} className="flex gap-2">
            <dt className="w-24 shrink-0 text-gray-400">{k}</dt>
            <dd className="break-all font-mono">{v}</dd>
          </div>
        ))}
        {details.error && (
          <div className="flex gap-2">
            <dt className="w-24 shrink-0 text-gray-400">Error</dt>
            <dd className="break-all font-mono">{details.error}</dd>
          </div>
        )}
        {details.requestSnippet && (
          <div className="flex gap-2">
            <dt className="w-24 shrink-0 text-gray-400">Request</dt>
            <dd className="break-all whitespace-pre-wrap font-mono">
              {details.requestSnippet}
            </dd>
          </div>
        )}
        {details.responseSnippet && (
          <div className="flex gap-2">
            <dt className="w-24 shrink-0 text-gray-400">Response</dt>
            <dd className="break-all whitespace-pre-wrap font-mono">
              {details.responseSnippet}
            </dd>
          </div>
        )}
      </dl>
    </details>
  );
}

function VertexAuthModePicker({
  value,
  onChange,
}: {
  value: "api-key" | "service-account";
  onChange: (v: "api-key" | "service-account") => void;
}) {
  const options: { id: "api-key" | "service-account"; label: string }[] = [
    { id: "service-account", label: "Service Account" },
    { id: "api-key", label: "API Key" },
  ];
  return (
    <div className="flex items-center gap-6">
      {options.map((o) => (
        <label
          key={o.id}
          className="flex cursor-pointer items-center gap-2 text-sm"
        >
          <input
            type="radio"
            name="vertex-auth-mode"
            checked={value === o.id}
            onChange={() => onChange(o.id)}
            className="h-4 w-4 accent-indigo-600"
          />
          <span
            className={`font-medium ${value === o.id ? "text-indigo-700" : "text-gray-700"}`}
          >
            {o.label}
          </span>
        </label>
      ))}
    </div>
  );
}

function ProviderFormModal({
  provider,
  initialSettings,
  catalogById,
  initialDefaultModel,
  initialKeyCount,
  onClose,
  onSaved,
}: {
  provider: string | null;
  initialSettings?: Record<string, unknown>;
  catalogById: Map<string, CatalogProvider>;
  initialDefaultModel?: string | null;
  initialKeyCount?: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const isVertex = provider === "google-vertex";
  const isCustom =
    provider != null &&
    !catalogById.has(provider) &&
    provider !== "google-vertex";
  const [selected, setSelected] = useState(provider ?? PROVIDER_CATALOG[0].id);
  const hasExistingKeys = (initialKeyCount ?? 0) > 0;
  const [customId, setCustomId] = useState(
    provider && isCustom ? provider : "",
  );
  const [customIdManuallyEdited, setCustomIdManuallyEdited] = useState(
    Boolean(provider && isCustom),
  );
  const [customName, setCustomName] = useState(
    isCustom ? String(initialSettings?.name ?? "") : "",
  );
  const [baseUrl, setBaseUrl] = useState(
    isCustom ? String(initialSettings?.baseUrl ?? "") : "",
  );
  const [chatPath, setChatPath] = useState(
    isCustom ? String(initialSettings?.chatCompletionPath ?? "") : "",
  );
  const [modelsPath, setModelsPath] = useState(
    isCustom ? String(initialSettings?.modelsPath ?? "") : "",
  );
  // [fork] W1: VPC transport (reach the upstream through a Worker binding).
  const [transport, setTransport] = useState<"public" | "vpc">(
    isCustom && initialSettings?.transport === "vpc" ? "vpc" : "public",
  );
  const [vpcBinding, setVpcBinding] = useState(
    isCustom ? String(initialSettings?.vpcBinding ?? "") : "",
  );
  // [fork] W3: JSON merged into every upstream request body.
  const [injectBodyText, setInjectBodyText] = useState(
    isCustom && initialSettings?.injectBody
      ? JSON.stringify(initialSettings.injectBody, null, 2)
      : "",
  );
  // [fork] W18: public model name → upstream model id.
  const [aliasesText, setAliasesText] = useState(
    isCustom && initialSettings?.modelAliases
      ? JSON.stringify(initialSettings.modelAliases, null, 2)
      : "",
  );
  const [keysText, setKeysText] = useState(hasExistingKeys ? KEY_MASK : "");
  const [accountId, setAccountId] = useState(
    provider === "cloudflare-workers-ai"
      ? String(initialSettings?.accountId ?? "")
      : "",
  );
  const [rotationStrategy, setRotationStrategy] = useState<
    "first" | "round-robin" | "failover"
  >(
    initialSettings?.rotationStrategy === "round-robin" ||
      initialSettings?.rotationStrategy === "failover"
      ? initialSettings.rotationStrategy
      : "first",
  );
  const [projectId, setProjectId] = useState(
    isVertex ? String(initialSettings?.projectId ?? "") : "",
  );
  const [location, setLocation] = useState(
    isVertex ? String(initialSettings?.location ?? "") : "",
  );
  const [authMode, setAuthMode] = useState<"api-key" | "service-account">(
    initialSettings?.authMode === "api-key" ? "api-key" : "service-account",
  );
  const [customModelsText, setCustomModelsText] = useState(
    (isVertex || isCustom) && Array.isArray(initialSettings?.customModels)
      ? (initialSettings.customModels as string[]).join("\n")
      : "",
  );
  const [detectedModels, setDetectedModels] = useState<string[]>(
    (isVertex || isCustom) && Array.isArray(initialSettings?.customModels)
      ? (initialSettings.customModels as string[])
      : [],
  );
  const [defaultModel, setDefaultModel] = useState(
    provider
      ? String(initialSettings?.defaultModel ?? initialDefaultModel ?? "")
      : (catalogById.get(PROVIDER_CATALOG[0].id)?.defaultModel ?? ""),
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<ProviderTestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [traceEnabled, setTraceEnabled] = useState(
    initialSettings?.trace === true,
  );
  const [showTraceConfirm, setShowTraceConfirm] = useState(false);
  // [fork] W20: whether /v1/images/edits may reach this vpc provider.
  const [imageEdits, setImageEdits] = useState(
    initialSettings?.imageEdits === true,
  );
  // [fork] W30: quality → step schedule and share of the full price.
  const [imageQualityText, setImageQualityText] = useState(
    initialSettings?.imageQuality
      ? JSON.stringify(initialSettings.imageQuality, null, 2)
      : "",
  );
  const [saveWarning, setSaveWarning] = useState<string | null>(null);

  const applyPreset = (preset: {
    name: string;
    id: string;
    baseUrl: string;
  }) => {
    setCustomName(preset.name);
    setCustomId(preset.id);
    setBaseUrl(preset.baseUrl);
    setCustomIdManuallyEdited(true);
  };

  const handleCustomNameChange = (name: string) => {
    setCustomName(name);
    if (!customIdManuallyEdited && provider == null) {
      setCustomId(slugify(name));
    }
  };

  const catalogEntry = catalogById.get(selected);
  const catalogName =
    catalogEntry?.name ?? (isCustom && customName ? customName : selected);
  const needsKey = catalogEntry?.needsKey ?? true;
  const isCustomSelected = selected === "custom";
  const showCustomFields = isCustomSelected || isCustom;
  const isVpc = showCustomFields && transport === "vpc"; // [fork] W1
  const targetProvider =
    provider != null ? provider : isCustomSelected ? customId.trim() : selected;

  const isMaskedKey = (v: string) => v.trim() === "" || v.trim() === KEY_MASK;

  const enteredKeys = () =>
    isMaskedKey(keysText)
      ? []
      : keysText
          .split("\n")
          .map((k) => k.trim())
          .filter(Boolean);

  const parseCustomModels = () =>
    customModelsText
      .split("\n")
      .map((c) => c.trim())
      .filter(Boolean);

  const canTest = () => {
    if (showCustomFields) {
      if (provider == null && !customId.trim()) return false;
      if (!baseUrl.trim()) return false;
      if (transport === "vpc" && !vpcBinding.trim()) return false; // [fork] W1
      return true;
    }
    const hasRealKey = !isMaskedKey(keysText);
    if (selected === "cloudflare-workers-ai" && !accountId.trim()) return false;
    if (selected === "google-vertex") {
      if (authMode === "service-account") {
        return (
          projectId.trim() && location.trim() && (hasRealKey || hasExistingKeys)
        );
      }
      return hasRealKey || hasExistingKeys;
    }
    return !(needsKey && !hasRealKey && !hasExistingKeys);
  };

  const buildBody = (): {
    keys?: string[];
    name?: string;
    settings?: Record<string, unknown>;
  } => {
    const defaultModelSetting =
      defaultModel.trim() !== "" ? { defaultModel: defaultModel.trim() } : {};
    const keys = enteredKeys();
    const keysSetting = keys.length ? { keys } : {};

    // Always send the trace flag so disabling it persists too.
    const traceSetting = { trace: traceEnabled };

    // For custom providers, send name as top-level field
    const nameSetting =
      showCustomFields && customName.trim() ? { name: customName.trim() } : {};

    if (selected === "google-vertex") {
      if (authMode === "service-account") {
        return {
          ...keysSetting,
          ...nameSetting,
          settings: {
            authMode,
            projectId: projectId.trim(),
            location: location.trim(),
            ...traceSetting,
            ...defaultModelSetting,
          },
        };
      }
      return {
        ...keysSetting,
        ...nameSetting,
        settings: {
          authMode,
          ...traceSetting,
          ...defaultModelSetting,
        },
      };
    }
    if (showCustomFields) {
      return {
        ...keysSetting,
        ...nameSetting,
        settings: {
          baseUrl: baseUrl.trim(),
          ...(chatPath.trim() ? { chatCompletionPath: chatPath.trim() } : {}),
          ...(modelsPath.trim() ? { modelsPath: modelsPath.trim() } : {}),
          // [fork] W1: vpc providers only reach the fixed /v1/ endpoints.
          ...(isVpc
            ? {
                chatCompletionPath: "/v1/chat/completions",
                modelsPath: "/v1/models",
              }
            : {}),
          transport,
          ...(transport === "vpc" ? { vpcBinding: vpcBinding.trim() } : {}),
          // [fork] W20: always sent for vpc, so unticking it persists.
          ...(isVpc ? { imageEdits } : {}),
          // [fork] W30: a JSON parse error surfaces through the caller's catch.
          ...(isVpc && imageQualityText.trim()
            ? { imageQuality: JSON.parse(imageQualityText) }
            : {}),
          // [fork] W3: a JSON parse error surfaces through the caller's catch.
          ...(injectBodyText.trim()
            ? { injectBody: JSON.parse(injectBodyText) }
            : {}),
          // [fork] W18: a JSON parse error surfaces through the caller's catch.
          ...(aliasesText.trim()
            ? { modelAliases: JSON.parse(aliasesText) }
            : {}),
          customModels: parseCustomModels(),
          rotationStrategy,
          ...traceSetting,
          ...defaultModelSetting,
        },
      };
    }
    return {
      ...keysSetting,
      ...nameSetting,
      settings: {
        ...(selected === "cloudflare-workers-ai"
          ? { accountId: accountId.trim() }
          : {}),
        rotationStrategy,
        ...traceSetting,
        ...defaultModelSetting,
      },
    };
  };

  const doSave = async () => {
    setSaving(true);
    try {
      const saved = await apiSend<{ warnings?: string[] }>(
        "PUT",
        `/api/providers/${targetProvider}`,
        {
          ...buildBody(),
          enabled: true,
        },
      );
      if (saved.warnings?.length) setSaveWarning(saved.warnings.join(" "));
      onSaved();
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  };

  const submit = async () => {
    setError(null);
    setSaveWarning(null);
    if (traceEnabled && initialSettings?.trace !== true) {
      setShowTraceConfirm(true);
      return;
    }
    await doSave();
  };

  const runTest = async () => {
    setError(null);
    setTesting(true);
    setTestResult(null);
    try {
      const result = await apiSend<ProviderTestResult>(
        "POST",
        `/api/providers/${targetProvider}/test`,
        buildBody(),
      );
      setTestResult(result);
    } catch (err) {
      setTestResult({ ok: false, error: (err as Error).message });
    } finally {
      setTesting(false);
    }
  };

  const runFetchModels = async () => {
    setError(null);
    setFetchingModels(true);
    setTestResult(null);
    try {
      const result = await apiSend<{
        ok: boolean;
        models?: { id: string; api: string }[];
        error?: string;
      }>("POST", `/api/providers/${targetProvider}/models`, buildBody());
      if (result.ok && result.models?.length) {
        const ids = result.models.map((m) => m.id);
        setDetectedModels(ids);
        setCustomModelsText(ids.join("\n"));
        if (!defaultModel.trim()) setDefaultModel(ids[0]);
        setTestResult({
          ok: true,
          modelCount: ids.length,
          details: { provider: targetProvider, modelCount: ids.length },
        });
      } else {
        setTestResult({
          ok: false,
          error: result.error ?? "No models returned",
        });
      }
    } catch (err) {
      setTestResult({ ok: false, error: (err as Error).message });
    } finally {
      setFetchingModels(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={provider ? `Configure ${catalogName}` : "Add provider"}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="outline"
            onClick={runTest}
            loading={testing}
            disabled={!canTest()}
          >
            <Wifi size={14} /> Test connection
          </Button>
          <Button onClick={submit} loading={saving}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {!provider && (
          <div>
            <Label>Provider</Label>
            <Select
              value={selected}
              onChange={(v) => {
                setSelected(v as string);
                if (!provider)
                  setDefaultModel(
                    catalogById.get(v as string)?.defaultModel ?? "",
                  );
              }}
              options={PROVIDER_CATALOG.map((p) => ({
                value: p.id,
                label: p.name,
              }))}
            />
          </div>
        )}
        {provider && (
          <p className="text-xs text-gray-500">
            Update credentials for this provider. Existing keys are preserved
            unless you enter new ones.
          </p>
        )}

        {selected === "google-vertex" ? (
          <>
            <div>
              <Label>Authentication</Label>
              <VertexAuthModePicker value={authMode} onChange={setAuthMode} />
            </div>
            {authMode === "service-account" && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Google Cloud project ID</Label>
                  <Input
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    placeholder="my-gcp-project"
                  />
                </div>
                <div>
                  <Label>Location</Label>
                  <Input
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    placeholder="us-central1 or global"
                  />
                </div>
              </div>
            )}
            <div>
              <Label>
                {authMode === "api-key"
                  ? "Google Cloud API key"
                  : "Service account JSON"}
              </Label>
              {authMode === "api-key" ? (
                <Input
                  value={keysText}
                  onChange={(e) => setKeysText(e.target.value)}
                  onFocus={() => isMaskedKey(keysText) && setKeysText("")}
                  placeholder={
                    hasExistingKeys
                      ? "Key already set — type to replace it"
                      : "AIza…"
                  }
                />
              ) : (
                <textarea
                  className="w-full rounded-md border border-gray-300 px-3 py-2 font-mono text-xs shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                  rows={6}
                  placeholder={
                    hasExistingKeys
                      ? "Service account already set — type to replace it"
                      : '{\n  "type": "service_account",\n  "client_email": "…",\n  "private_key": "-----BEGIN PRIVATE KEY-----…"\n}'
                  }
                  value={keysText}
                  onChange={(e) => setKeysText(e.target.value)}
                  onFocus={() => isMaskedKey(keysText) && setKeysText("")}
                />
              )}
              <p className="mt-1 text-[11px] text-gray-400">
                {authMode === "api-key"
                  ? "Vertex AI Express Mode — just an API key, no project setup. Create a Google Cloud (or Gemini) API key in your project."
                  : "Paste the service-account JSON. We mint a short-lived OAuth2 token server-side; the key is encrypted at rest."}
              </p>
            </div>
          </>
        ) : showCustomFields ? (
          <>
            {provider == null && (
              <div>
                <Label>Quick Presets</Label>
                <div className="flex flex-wrap gap-1.5">
                  {CUSTOM_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => applyPreset(p)}
                      className="rounded border border-gray-200 bg-gray-50 px-2.5 py-1 text-xs font-medium text-gray-700 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 transition"
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <Label>Provider Name</Label>
              <Input
                value={customName}
                onChange={(e) => handleCustomNameChange(e.target.value)}
                placeholder="e.g. My Local Ollama or Together AI"
              />
            </div>

            <div>
              <Label>Base URL</Label>
              <Input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="http://localhost:11434/v1 or https://api.together.xyz/v1"
              />
              <p className="mt-1 text-[11px] text-gray-400">
                The root OpenAI-compatible API endpoint.
              </p>
            </div>

            {/* [fork] W1: VPC transport */}
            <div>
              <Label>Transport</Label>
              <Select
                value={transport}
                onChange={(value) => setTransport(value as "public" | "vpc")}
                options={[
                  { value: "public", label: "Public internet" },
                  { value: "vpc", label: "Workers VPC binding" },
                ]}
              />
              <p className="mt-1 text-[11px] text-gray-400">
                VPC reaches a private host through a Cloudflare Tunnel. The base
                URL is then the address on that private network.
              </p>
            </div>

            {transport === "vpc" && (
              <div>
                <Label>VPC binding</Label>
                <Input
                  value={vpcBinding}
                  onChange={(e) => setVpcBinding(e.target.value)}
                  placeholder="e.g. HALOGEN"
                />
                <p className="mt-1 text-[11px] text-gray-400">
                  Worker binding name. Must be listed in the VPC_BINDINGS
                  variable.
                </p>
              </div>
            )}

            <div>
              <Label>API Key (optional for local servers)</Label>
              <Input
                type="password"
                placeholder={
                  hasExistingKeys
                    ? "Key already stored — type to replace"
                    : "sk-… (leave empty for Ollama / LM Studio)"
                }
                value={keysText}
                onChange={(e) => setKeysText(e.target.value)}
                onFocus={() => isMaskedKey(keysText) && setKeysText("")}
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <Label>Default Model</Label>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={runFetchModels}
                  loading={fetchingModels}
                  disabled={
                    !baseUrl.trim() || (provider == null && !targetProvider)
                  }
                >
                  <Sparkles size={13} className="text-indigo-600" /> Auto-Detect
                  Models
                </Button>
              </div>
              <Input
                value={defaultModel}
                onChange={(e) => setDefaultModel(e.target.value)}
                placeholder="e.g. llama3.2:latest or mistral-7b"
              />
              {detectedModels.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5 items-center">
                  <span className="text-[11px] text-gray-400">Detected:</span>
                  {detectedModels.slice(0, 8).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setDefaultModel(m)}
                      className={`rounded-full px-2 py-0.5 text-[11px] border transition ${
                        defaultModel === m
                          ? "bg-indigo-600 text-white border-indigo-600"
                          : "bg-gray-100 text-gray-700 border-gray-200 hover:bg-gray-200"
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                  {detectedModels.length > 8 && (
                    <span className="text-[11px] text-gray-400">
                      +{detectedModels.length - 8} more
                    </span>
                  )}
                </div>
              )}
            </div>

            <details className="rounded-lg border border-gray-200 bg-gray-50/50 p-3 text-xs">
              <summary className="cursor-pointer font-medium text-gray-700 select-none">
                Advanced Settings (Slug ID & Paths)
              </summary>
              <div className="mt-3 space-y-3 border-t border-gray-200/60 pt-3">
                {provider == null && (
                  <div>
                    <Label>
                      Provider Slug ID (used in requests as `slug/model`)
                    </Label>
                    <Input
                      value={customId}
                      onChange={(e) => {
                        setCustomId(e.target.value);
                        setCustomIdManuallyEdited(true);
                      }}
                      placeholder="e.g. my-ollama"
                    />
                    <p className="mt-1 text-[11px] text-gray-400">
                      Request format:{" "}
                      <code>
                        {customId ? `${customId}/model-id` : "slug/model-id"}
                      </code>
                    </p>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Chat Completion Path</Label>
                    <Input
                      value={chatPath}
                      onChange={(e) => setChatPath(e.target.value)}
                      placeholder="/v1/chat/completions"
                    />
                  </div>
                  <div>
                    <Label>Models List Path</Label>
                    <Input
                      value={modelsPath}
                      onChange={(e) => setModelsPath(e.target.value)}
                      placeholder="/v1/models"
                    />
                  </div>
                </div>
                <div>
                  <Label>
                    Pinned Custom Model IDs (one per line, optional)
                  </Label>
                  <textarea
                    className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 font-mono text-xs shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                    rows={2}
                    placeholder={"my-model-1\nmy-model-2"}
                    value={customModelsText}
                    onChange={(e) => setCustomModelsText(e.target.value)}
                  />
                  <p className="mt-1 text-[11px] text-gray-400">
                    Explicitly list model IDs to expose in /v1/models if the
                    endpoint has no /models route.
                  </p>
                </div>
                {/* [fork] W3 */}
                <div>
                  <Label>Inject into request body (JSON, optional)</Label>
                  <textarea
                    className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 font-mono text-xs shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                    rows={3}
                    placeholder={'{"return_progress": true}'}
                    value={injectBodyText}
                    onChange={(e) => setInjectBodyText(e.target.value)}
                  />
                  <p className="mt-1 text-[11px] text-gray-400">
                    Merged into every chat request; the client's own values win.
                    stream_options is added to streaming requests only.
                  </p>
                </div>
                {/* [fork] W18 */}
                <div>
                  <Label>Model aliases (JSON, optional)</Label>
                  <textarea
                    className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 font-mono text-xs shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                    rows={3}
                    placeholder={'{"friendly-name": "upstream-model-id"}'}
                    value={aliasesText}
                    onChange={(e) => setAliasesText(e.target.value)}
                  />
                  <p className="mt-1 text-[11px] text-gray-400">
                    /v1/models lists the friendly name instead of the upstream
                    id, and requests using it reach the upstream id.
                  </p>
                </div>
                {/* [fork] W20 */}
                {isVpc && (
                  <div>
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-gray-700 select-none">
                      <input
                        type="checkbox"
                        checked={imageEdits}
                        onChange={(e) => setImageEdits(e.target.checked)}
                        className="h-3.5 w-3.5"
                      />
                      Serve image edits (/v1/images/edits)
                    </label>
                    <p className="mt-1 text-[11px] text-gray-400">
                      Only for an image server that supports edits; requests to
                      a provider without it are refused.
                    </p>
                  </div>
                )}
                {/* [fork] W30 */}
                {isVpc && (
                  <div>
                    <Label>Image quality (JSON, optional)</Label>
                    <textarea
                      className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 font-mono text-xs shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                      rows={3}
                      placeholder={
                        '{"low": {"sigmas": [1, 0.5, 0], "cost": 0.5}}'
                      }
                      value={imageQualityText}
                      onChange={(e) => setImageQualityText(e.target.value)}
                    />
                    <p className="mt-1 text-[11px] text-gray-400">
                      Only for sd-cpp: the step schedule each quality renders
                      with and its share of the full price. A quality left out
                      uses the server's schedule at the full price, so {"{}"}{" "}
                      charges every quality the same. Empty keeps OpenAI's
                      prices.
                    </p>
                  </div>
                )}
              </div>
            </details>
          </>
        ) : (
          <div>
            <Label>API key(s)</Label>
            <textarea
              className="w-full rounded-md border border-gray-300 px-3 py-2 font-mono text-xs shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              rows={3}
              placeholder={
                hasExistingKeys
                  ? "Key already set — type to replace it"
                  : needsKey === false
                    ? "(optional for local providers)"
                    : "sk-…"
              }
              value={keysText}
              onChange={(e) => setKeysText(e.target.value)}
              onFocus={() => isMaskedKey(keysText) && setKeysText("")}
            />
            <p className="mt-1 text-[11px] text-gray-400">
              {hasExistingKeys
                ? `${initialKeyCount} key${initialKeyCount === 1 ? "" : "s"} already stored (encrypted at rest). Leave as-is to keep them, or type new key(s) to replace them.`
                : "One key per line. Keys are encrypted at rest."}
            </p>
          </div>
        )}

        {!showCustomFields && selected === "cloudflare-workers-ai" && (
          <div>
            <Label>Cloudflare account ID</Label>
            <Input
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              placeholder="32-character Cloudflare account ID"
            />
            <p className="mt-1 text-[11px] text-gray-400">
              Used to build the Workers AI API endpoint. API tokens must have
              Workers AI access.
            </p>
          </div>
        )}

        {!showCustomFields && (
          <div>
            <Label>Default model</Label>
            <Input
              value={defaultModel}
              onChange={(e) => setDefaultModel(e.target.value)}
              placeholder="e.g. gemini-2.5-flash"
            />
            <p className="mt-1 text-[11px] text-gray-400">
              Used when a request omits the model id, and by the connection
              test. Leave empty to use the built-in default.
            </p>
          </div>
        )}

        <div className="rounded-lg border border-gray-200 bg-gray-50/50 p-3">
          <Label>API key rotation</Label>
          <Select
            value={rotationStrategy}
            onChange={(value) =>
              setRotationStrategy(value as "first" | "round-robin" | "failover")
            }
            options={[
              { value: "first", label: "First key only" },
              { value: "round-robin", label: "Round-robin with failover" },
              { value: "failover", label: "First key, then fail over" },
            ]}
          />
          <p className="mt-1 text-[11px] text-gray-400">
            Retries another key only for authentication, rate-limit, or server
            errors before a response stream starts.
          </p>
        </div>

        <div
          className={`rounded-lg border p-3 ${
            traceEnabled
              ? "border-amber-300 bg-amber-50"
              : "border-gray-200 bg-gray-50/50"
          }`}
        >
          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-gray-700 select-none">
            <input
              type="checkbox"
              checked={traceEnabled}
              onChange={(e) => {
                setTraceEnabled(e.target.checked);
                setSaveWarning(null);
              }}
              className="h-3.5 w-3.5 accent-amber-600"
            />
            Diagnostic tracing (testing only)
          </label>
          <p className="mt-1 text-[11px] text-gray-500">
            When enabled, every request to this provider logs the full raw +
            converted request/response payloads for debugging — including user
            message content. Keep it off in production.
          </p>
        </div>

        {testResult && (
          <div>
            <p
              className={`flex items-start gap-1 text-xs ${testResult.ok ? "text-green-600" : "text-red-600"}`}
            >
              {testResult.ok ? (
                <CheckCircle2 size={13} className="mt-0.5 shrink-0" />
              ) : (
                <XCircle size={13} className="mt-0.5 shrink-0" />
              )}
              <span>
                {testResult.ok
                  ? `Connection OK${testResult.modelCount != null ? ` — ${testResult.modelCount} models available` : ""}. You can save this provider.`
                  : `Connection failed${testResult.status ? ` (HTTP ${testResult.status})` : ""}${testResult.error ? `: ${testResult.error}` : ""}`}
              </span>
            </p>
            <TestResultDiagnostics details={testResult.details} />
          </div>
        )}
        {error && <p className="text-xs text-red-600">{error}</p>}
        {saveWarning && (
          <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-800">
            {saveWarning}
          </p>
        )}
      </div>

      <ConfirmModal
        open={showTraceConfirm}
        onClose={() => setShowTraceConfirm(false)}
        onConfirm={() => {
          setShowTraceConfirm(false);
          doSave();
        }}
        title="Enable diagnostic tracing?"
        confirmLabel="Enable & Save"
        tone="warning"
        message={
          <div className="space-y-2">
            <p>
              Full request and response payloads —{" "}
              <strong>including user message content</strong> — will be written
              to the server logs for every request to this provider.
            </p>
            <p className="text-xs text-gray-500">
              This is intended for testing/debugging only. Remember to disable
              it afterwards to protect user privacy and avoid excess log volume.
            </p>
          </div>
        }
      />
    </Modal>
  );
}
