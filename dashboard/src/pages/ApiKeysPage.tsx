import { ExpiryField } from "../components/ExpiryField";
import { KeyExpiryCell } from "../components/KeyExpiryCell";
import { KeyPriorityField } from "../components/KeyPriorityField";
import { KeyStatusBadge } from "../components/KeyStatusBadge";
import { ProviderScopeField } from "../components/ProviderScopeField";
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
import { apiGet, apiSend, ApiKeyView, ProviderView } from "../lib/api";
import { fmtDate } from "../lib/format";
import { fromLocalInputValue, toLocalInputValue } from "../lib/keyExpiry";
import { applyKeyPriority, keyPriority } from "../lib/keyPriority";
import {
  applyProviderSelection,
  initialProviderSelection,
  keyProviderIds,
} from "../lib/keyProviders";
import { groupKeysByView, type KeyView } from "../lib/keyViews";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  Copy,
  KeyRound,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

const KEY_VIEWS: { value: KeyView; label: string }[] = [
  { value: "active", label: "Active" },
  { value: "inactive", label: "Inactive" },
  { value: "archived", label: "Archived" },
];

export function ApiKeysPage() {
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [editingKey, setEditingKey] = useState<ApiKeyView | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ApiKeyView | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<ApiKeyView | null>(null);
  const [view, setView] = useState<KeyView>("active");
  const [created, setCreated] = useState<{
    id: string;
    key: string;
    name: string;
    endpoint?: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const keys = useQuery({
    queryKey: ["keys"],
    queryFn: () => apiGet<{ keys: ApiKeyView[] }>("/api/keys"),
  });

  // Fetch configured providers instead of the full catalog
  const providers = useQuery({
    queryKey: ["providers"],
    queryFn: () => apiGet<{ providers: ProviderView[] }>("/api/providers"),
  });

  const providerOptions =
    providers.data?.providers.map((p) => ({
      value: p.provider,
      label: p.name,
    })) ?? [];
  const providerName = (id: string | undefined) =>
    id ? (providerOptions.find((o) => o.value === id)?.label ?? id) : undefined;

  const revoke = useMutation({
    mutationFn: (id: string) => apiSend("DELETE", `/api/keys/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["keys"] }),
  });

  const setArchived = useMutation({
    mutationFn: ({ id, archived }: { id: string; archived: boolean }) =>
      apiSend("POST", `/api/keys/${id}/${archived ? "archive" : "unarchive"}`),
    onMutate: () => setError(null),
    onError: (err) => setError((err as Error).message),
    onSettled: () => qc.invalidateQueries({ queryKey: ["keys"] }),
  });

  const rotate = useMutation({
    mutationFn: (id: string) =>
      apiSend<{ id: string; key: string; endpoint: string }>(
        "POST",
        `/api/keys/${id}/rotate`,
      ),
    onSuccess: (data) =>
      setCreated({
        id: data.id,
        key: data.key,
        name: "rotated key",
        endpoint: data.endpoint,
      }),
    onError: (err) => setError((err as Error).message),
    // Success can reactivate a key; a 409 means it was archived elsewhere.
    // Either way it changes view.
    onSettled: () => qc.invalidateQueries({ queryKey: ["keys"] }),
  });

  if (keys.isLoading) return <Spinner label="Loading keys…" />;
  if (keys.error)
    return (
      <EmptyState
        title="Could not load keys"
        description={keys.error.message}
      />
    );

  const list = keys.data?.keys ?? [];
  const groups = groupKeysByView(list, Math.floor(Date.now() / 1000));
  const visible = groups[view];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-gray-900">API Keys</h1>
          <p className="text-sm text-gray-500">
            Programmatic keys for the OpenAI-compatible proxy endpoints.
          </p>
        </div>
        <Button
          onClick={() => {
            setError(null);
            setCreating(true);
          }}
        >
          <Plus size={15} /> Create key
        </Button>
      </div>

      {list.length > 0 && (
        <div
          role="group"
          aria-label="Filter keys"
          className="flex flex-wrap gap-2"
        >
          {KEY_VIEWS.map((v) => (
            <Button
              key={v.value}
              size="sm"
              variant={view === v.value ? "primary" : "outline"}
              aria-pressed={view === v.value}
              onClick={() => setView(v.value)}
            >
              {v.label} ({groups[v.value].length})
            </Button>
          ))}
        </div>
      )}

      {list.length === 0 ? (
        <Card>
          <EmptyState
            icon={<KeyRound size={36} />}
            title="No API keys yet"
            description="Create a key and use it as the bearer token when calling /v1/chat/completions."
          />
        </Card>
      ) : visible.length === 0 ? (
        <Card>
          <EmptyState icon={<KeyRound size={36} />} title={`No ${view} keys`} />
        </Card>
      ) : (
        <Card>
          <div className="-m-5 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-gray-100 text-xs uppercase tracking-wide text-gray-400">
                  <th className="px-5 py-3 font-medium">Name</th>
                  <th className="px-5 py-3 font-medium">Prefix</th>
                  <th className="px-5 py-3 font-medium">Endpoint</th>
                  <th className="px-5 py-3 font-medium">Provider</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                  <th className="px-5 py-3 font-medium">Spend cap</th>
                  <th className="px-5 py-3 font-medium">Expires</th>
                  <th className="px-5 py-3 font-medium">Last used</th>
                  <th className="px-5 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((k) => (
                  <tr
                    key={k.id}
                    className="border-b border-gray-50 last:border-0"
                  >
                    <td className="px-5 py-3 font-medium text-gray-800">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to={`/api-keys/${encodeURIComponent(k.id)}`}
                          className="hover:text-indigo-700 hover:underline"
                        >
                          {k.name}
                        </Link>
                        {/* [fork] W31 */}
                        {keyPriority(k.scopes) === "high" && (
                          <Badge tone="blue">High priority</Badge>
                        )}
                        {keyPriority(k.scopes) === "low" && (
                          <Badge>Low priority</Badge>
                        )}
                      </div>
                    </td>
                    <td className="px-5 py-3 font-mono text-xs text-gray-500">
                      {k.keyPrefix}…
                    </td>
                    <td className="px-5 py-3">
                      {k.endpoint ? (
                        <code className="text-xs text-gray-600">
                          {k.endpoint}
                        </code>
                      ) : (
                        <span className="text-gray-400">—</span>
                      )}
                    </td>
                    <td className="px-5 py-3">
                      {keyProviderIds(k.scopes).length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {keyProviderIds(k.scopes).map((id) => (
                            <Badge key={id} tone="indigo">
                              {providerName(id)}
                            </Badge>
                          ))}
                        </div>
                      ) : (
                        <span className="text-gray-400">—</span>
                      )}
                    </td>
                    <td className="px-5 py-3">
                      <KeyStatusBadge
                        status={k.status}
                        expiresAt={k.expiresAt}
                      />
                    </td>
                    <td className="px-5 py-3 text-gray-600">
                      {k.scopes.spendCapUsd ? `$${k.scopes.spendCapUsd}` : "—"}
                    </td>
                    <td className="px-5 py-3 whitespace-nowrap">
                      <KeyExpiryCell expiresAt={k.expiresAt} />
                    </td>
                    <td className="px-5 py-3 text-gray-500">
                      {fmtDate(k.lastUsedAt)}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="inline-flex gap-1">
                        {view === "archived" ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              setArchived.mutate({ id: k.id, archived: false })
                            }
                            title="Unarchive"
                            aria-label="Unarchive"
                          >
                            <ArchiveRestore size={13} />
                          </Button>
                        ) : (
                          <>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                setError(null);
                                setEditingKey(k);
                              }}
                              title="Edit"
                            >
                              <Pencil size={13} />
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => rotate.mutate(k.id)}
                              title="Rotate"
                            >
                              <RotateCcw size={13} />
                            </Button>
                            {k.status === "active" && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setRevokeTarget(k)}
                                title="Revoke"
                              >
                                <Trash2 size={13} className="text-red-500" />
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setArchiveTarget(k)}
                              title="Archive"
                              aria-label="Archive"
                            >
                              <Archive size={13} />
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {creating && (
        <CreateKeyModal
          providerOptions={providerOptions}
          onClose={() => setCreating(false)}
          onCreated={(data) => {
            setCreating(false);
            setCreated(data);
            qc.invalidateQueries({ queryKey: ["keys"] });
          }}
          onError={setError}
        />
      )}

      {editingKey && (
        <EditKeyModal
          apiKey={editingKey}
          providerOptions={providerOptions}
          onClose={() => setEditingKey(null)}
          onUpdated={() => {
            setEditingKey(null);
            qc.invalidateQueries({ queryKey: ["keys"] });
          }}
          onError={(message) => {
            setError(message);
            // The key may have been archived since the list loaded.
            qc.invalidateQueries({ queryKey: ["keys"] });
          }}
        />
      )}

      {created && (
        <KeyRevealModal
          key={created.id}
          data={created}
          onClose={() => setCreated(null)}
        />
      )}
      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">
          {error}
        </div>
      )}

      <ConfirmModal
        open={revokeTarget != null}
        onClose={() => setRevokeTarget(null)}
        onConfirm={() => {
          if (revokeTarget) {
            revoke.mutate(revokeTarget.id);
            setRevokeTarget(null);
          }
        }}
        title={`Revoke key "${revokeTarget?.name}"?`}
        confirmLabel="Revoke Key"
        tone="danger"
        message={
          <p>
            Are you sure you want to revoke{" "}
            <strong>{revokeTarget?.name}</strong>? Any applications or SDKs
            using this key will immediately receive 401 Unauthorized errors.
          </p>
        }
      />

      <ConfirmModal
        open={archiveTarget != null}
        onClose={() => setArchiveTarget(null)}
        onConfirm={() => {
          if (archiveTarget) {
            setArchived.mutate({ id: archiveTarget.id, archived: true });
            setArchiveTarget(null);
          }
        }}
        title={`Archive key "${archiveTarget?.name}"?`}
        confirmLabel="Archive Key"
        tone="danger"
        message={
          <p>
            This revokes the key immediately and moves it to Archived. Its usage
            history is kept. Unarchiving it later will not reactivate it.
            {archiveTarget?.name === "Playground" &&
              " The next playground request for a new key will unarchive and reactivate it."}
          </p>
        }
      />
    </div>
  );
}

function EditKeyModal({
  apiKey,
  providerOptions,
  onClose,
  onUpdated,
  onError,
}: {
  apiKey: ApiKeyView;
  providerOptions: { value: string; label: string }[];
  onClose: () => void;
  onUpdated: () => void;
  onError: (msg: string) => void;
}) {
  const [name, setName] = useState(apiKey.name);
  const [spendCapUsd, setSpendCapUsd] = useState(
    apiKey.scopes.spendCapUsd !== undefined
      ? String(apiKey.scopes.spendCapUsd)
      : "",
  );
  const [providerSelection, setProviderSelection] = useState(
    initialProviderSelection(apiKey.scopes),
  );
  const [priority, setPriority] = useState(keyPriority(apiKey.scopes)); // [fork] W31
  const [status, setStatus] = useState(apiKey.status);
  const initialExpiry = toLocalInputValue(apiKey.expiresAt);
  const [expiry, setExpiry] = useState(initialExpiry);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    setSaving(true);
    try {
      const scopes = applyKeyPriority(
        applyProviderSelection(
          apiKey.scopes,
          providerSelection.selected,
          providerSelection.defaultProvider,
        ),
        priority,
      );
      const cap = parseFloat(spendCapUsd);
      if (spendCapUsd.trim() !== "" && Number.isFinite(cap) && cap > 0) {
        scopes.spendCapUsd = cap;
      } else {
        delete scopes.spendCapUsd;
      }

      await apiSend("PATCH", `/api/keys/${apiKey.id}`, {
        name: name.trim() || apiKey.name,
        status,
        scopes,
        // Only send when changed, so an already-past expiry can be left as is.
        ...(expiry !== initialExpiry
          ? { expiresAt: fromLocalInputValue(expiry) }
          : {}),
      });
      onUpdated();
    } catch (err) {
      onError((err as Error).message);
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Edit API Key — ${apiKey.name}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={saving}>
            Save changes
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <Label>Name</Label>
          <Input
            placeholder="e.g. production"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <ProviderScopeField
          options={providerOptions}
          value={providerSelection}
          onChange={setProviderSelection}
        />
        <KeyPriorityField value={priority} onChange={setPriority} />
        <div>
          <Label>Spend cap (USD, optional)</Label>
          <Input
            type="number"
            min="0"
            step="0.01"
            placeholder="e.g. 50 (leave blank for unlimited)"
            value={spendCapUsd}
            onChange={(e) => setSpendCapUsd(e.target.value)}
          />
        </div>
        <ExpiryField value={expiry} onChange={setExpiry} />
        <div>
          <Label>Status</Label>
          <Select
            className="w-full"
            value={status}
            onChange={(v) => setStatus(v as "active" | "revoked")}
            options={[
              { value: "active", label: "Active" },
              { value: "revoked", label: "Revoked" },
            ]}
          />
        </div>
      </div>
    </Modal>
  );
}

function CreateKeyModal({
  providerOptions,
  onClose,
  onCreated,
  onError,
}: {
  providerOptions: { value: string; label: string }[];
  onClose: () => void;
  onCreated: (d: {
    id: string;
    key: string;
    name: string;
    endpoint?: string;
  }) => void;
  onError: (msg: string) => void;
}) {
  const [name, setName] = useState("");
  const [spendCapUsd, setSpendCapUsd] = useState("");
  const [providerSelection, setProviderSelection] = useState(
    initialProviderSelection({}),
  );
  const [priority, setPriority] = useState(keyPriority({})); // [fork] W31
  const [expiry, setExpiry] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    setSaving(true);
    try {
      const scopes = applyKeyPriority(
        applyProviderSelection(
          {},
          providerSelection.selected,
          providerSelection.defaultProvider,
        ),
        priority,
      );
      const cap = parseFloat(spendCapUsd);
      if (spendCapUsd.trim() !== "" && Number.isFinite(cap) && cap > 0)
        scopes.spendCapUsd = cap;
      const expiresAt = fromLocalInputValue(expiry);
      const res = await apiSend<{
        id: string;
        key: string;
        name: string;
        endpoint: string;
      }>("POST", "/api/keys", {
        name: name.trim() || "default",
        scopes,
        ...(expiresAt !== null ? { expiresAt } : {}),
      });
      onCreated(res);
    } catch (err) {
      onError((err as Error).message);
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Create API key"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={saving}>
            Create
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <Label>Name</Label>
          <Input
            placeholder="e.g. production"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <ProviderScopeField
          options={providerOptions}
          value={providerSelection}
          onChange={setProviderSelection}
        />
        <KeyPriorityField value={priority} onChange={setPriority} />
        <div>
          <Label>Spend cap (USD, optional)</Label>
          <Input
            type="number"
            min="0"
            step="0.01"
            placeholder="e.g. 50"
            value={spendCapUsd}
            onChange={(e) => setSpendCapUsd(e.target.value)}
          />
        </div>
        <ExpiryField value={expiry} onChange={setExpiry} />
      </div>
    </Modal>
  );
}

function KeyRevealModal({
  data,
  onClose,
}: {
  data: { id: string; key: string; name: string; endpoint?: string };
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [copiedEndpoint, setCopiedEndpoint] = useState(false);
  return (
    <Modal
      open
      onClose={onClose}
      title={`Key created — ${data.name}`}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="space-y-4">
        <div>
          <p className="mb-2 text-xs text-amber-700">
            Copy this key now. It will not be shown again.
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 truncate rounded-md bg-gray-100 px-3 py-2 font-mono text-xs">
              {data.key}
            </code>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                navigator.clipboard.writeText(data.key);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              <Copy size={13} /> {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        </div>

        {data.endpoint && (
          <div>
            <p className="mb-2 text-xs text-gray-600">
              Base URL for OpenAI-compatible clients:
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 truncate rounded-md bg-gray-100 px-3 py-2 font-mono text-xs">
                {data.endpoint}
              </code>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  navigator.clipboard.writeText(data.endpoint!);
                  setCopiedEndpoint(true);
                  setTimeout(() => setCopiedEndpoint(false), 1500);
                }}
              >
                <Copy size={13} /> {copiedEndpoint ? "Copied" : "Copy"}
              </Button>
            </div>
            <p className="mt-1 text-[11px] text-gray-400">
              Use this as the base_url in OpenAI SDK or compatible clients.
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
}
