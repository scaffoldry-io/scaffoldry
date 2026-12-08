import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Drawer } from "./ui/Drawer";
import { getAuthToken, getBaseUrl } from "./api";

export interface McpConnectFlyoutProps {
  open: boolean;
  onClose: () => void;
  isAdmin?: boolean;
  eppn?: string;
  onNavigateToProposals?: (proposalId?: string) => void;
}

type OptionalToolsetId = "data" | "build" | "access" | "governance" | "admin";
type ClientTabId = "claude" | "codex" | "json";
type TokenOpId = "read" | "create" | "update" | "delete";

interface ToolsetOption {
  id: "core" | OptionalToolsetId;
  name: string;
  sentence: string;
  toolCount: number;
  alwaysOn?: boolean;
  adminOnly?: boolean;
}

interface PendingProposalItem {
  proposal_id: string;
  workspace_id: string;
  app_slug: string;
  summary: string;
  proposed_by: string;
  created_at: string;
  tier?: string;
  path?: string;
  reasons?: string[];
}

/**
 * The six real MCP toolsets (`crates/scaffoldry-core/src/token_scope.rs` and `docs/plans/mcp-toolsets.md`).
 * `core` is always on and never sent in `scope.toolsets` or OAuth `mcp:*` scopes.
 * An agent token holds at most 3 chosen toolsets.
 */
const TOOLSET_OPTIONS: ToolsetOption[] = [
  {
    id: "core",
    name: "Core",
    sentence: "Core: find workspaces, apps and datasets, start and finish tasks, and ask for access.",
    toolCount: 13,
    alwaysOn: true,
  },
  {
    id: "data",
    name: "Data",
    sentence: "Data: read, add, change and delete records, and use views and exports.",
    toolCount: 12,
  },
  {
    id: "build",
    name: "Build",
    sentence: "Build: propose changes to apps, review them, and manage workspaces.",
    toolCount: 9,
  },
  {
    id: "access",
    name: "Access",
    sentence: "Access: draft access changes and suggest who needs access.",
    toolCount: 2,
  },
  {
    id: "governance",
    name: "Governance",
    sentence: "Governance: read the policy library and propose rules.",
    toolCount: 8,
  },
  {
    id: "admin",
    name: "Admin",
    sentence: "Admin: see the platform inventory. Platform Admins only.",
    toolCount: 1,
    adminOnly: true,
  },
];

const MAX_CHOSEN_TOOLSETS = 3;

const TOKEN_OP_OPTIONS: { id: TokenOpId; label: string }[] = [
  { id: "read", label: "Read" },
  { id: "create", label: "Create" },
  { id: "update", label: "Update" },
  { id: "delete", label: "Delete" },
];

const CLIENT_TABS: { id: ClientTabId; label: string }[] = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "json", label: "MCP JSON" },
];

function buildClientSnippet(
  tab: ClientTabId,
  mcpUrl: string,
  toolsets: OptionalToolsetId[]
): string {
  const oauthScopes = toolsets.map((t) => `mcp:${t}`);
  const scopeString = oauthScopes.join(" ");

  if (tab === "claude") {
    const scopeLine = scopeString
      ? `# OAuth scopes (pre-ticked on consent): ${scopeString}`
      : "# OAuth scopes: core only (no extra mcp:* toolsets)";
    return `${scopeLine}\nclaude mcp add --transport http scaffoldry ${mcpUrl} \\\n  --header "Authorization: Bearer <YOUR_AGENT_TOKEN>"`;
  }
  if (tab === "codex") {
    const scopeArray = oauthScopes.map((s) => `"${s}"`).join(", ");
    return `[mcp_servers.scaffoldry]\nurl = "${mcpUrl}"\nbearer_token_env_var = "SCAFFOLDRY_TOKEN"\nscopes = [${scopeArray}]`;
  }
  return JSON.stringify(
    {
      mcpServers: {
        scaffoldry: {
          url: mcpUrl,
          headers: {
            Authorization: "Bearer <YOUR_AGENT_TOKEN>",
          },
          oauth: {
            scope: scopeString,
          },
        },
      },
    },
    null,
    2
  );
}

export const McpConnectFlyout: React.FC<McpConnectFlyoutProps> = ({
  open,
  onClose,
  isAdmin = false,
  eppn,
  onNavigateToProposals,
}) => {
  const [selectedToolsets, setSelectedToolsets] = useState<OptionalToolsetId[]>(["data"]);
  const [label, setLabel] = useState("");
  const [days, setDays] = useState(30);
  const [limitToAppTable, setLimitToAppTable] = useState(false);
  const [appSlug, setAppSlug] = useState("");
  const [tableId, setTableId] = useState("");
  const [selectedOps, setSelectedOps] = useState<TokenOpId[]>(["read"]);
  const [minting, setMinting] = useState(false);
  const [mintError, setMintError] = useState<string | null>(null);
  const [mintedSecret, setMintedSecret] = useState<string | null>(null);

  const [activeClientTab, setActiveClientTab] = useState<ClientTabId>("claude");
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);

  const [proposals, setProposals] = useState<PendingProposalItem[]>([]);
  const [proposalsLoading, setProposalsLoading] = useState(false);
  const [proposalsError, setProposalsError] = useState<string | null>(null);

  const mcpUrl = useMemo(() => {
    if (typeof window !== "undefined" && window.location?.origin) {
      return `${window.location.origin}/api/v1/mcp`;
    }
    return "/api/v1/mcp";
  }, []);

  const visibleToolsets = useMemo(
    () => TOOLSET_OPTIONS.filter((t) => !t.adminOnly || isAdmin),
    [isAdmin]
  );

  // Clear one-time minted secret and transient errors whenever the flyout closes.
  useEffect(() => {
    if (!open) {
      setMintedSecret(null);
      setMintError(null);
      setCopyFeedback(null);
      setCopyError(null);
    }
  }, [open]);

  // If admin privileges change to false, remove `admin` from chosen toolsets.
  useEffect(() => {
    if (!isAdmin) {
      setSelectedToolsets((prev) => prev.filter((id) => id !== "admin"));
    }
  }, [isAdmin]);

  const loadPendingProposals = useCallback(async (signal?: AbortSignal) => {
    setProposalsLoading(true);
    setProposalsError(null);
    try {
      const token = getAuthToken();
      const headers: Record<string, string> = {};
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      const res = await fetch(`${getBaseUrl()}/me/proposals/to-decide`, {
        method: "GET",
        headers,
        signal,
      });
      if (!res.ok) {
        let message = `Could not load proposals (HTTP ${res.status})`;
        try {
          const body = await res.json();
          if (body && typeof body.error === "string" && body.error.trim()) {
            message = body.error;
          }
        } catch {
          // Response body was not JSON; keep HTTP status message.
          message = `Could not load proposals (HTTP ${res.status} ${res.statusText})`.trim();
        }
        if (!signal?.aborted) {
          setProposalsError(message);
        }
        return;
      }
      const data = await res.json();
      if (!signal?.aborted) {
        const list = Array.isArray(data) ? data : Array.isArray(data?.proposals) ? data.proposals : [];
        setProposals(list);
      }
    } catch (err) {
      if (signal?.aborted) return;
      setProposalsError(err instanceof Error ? err.message : "Could not reach the server for proposals.");
    } finally {
      if (!signal?.aborted) {
        setProposalsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void loadPendingProposals(controller.signal);
    return () => {
      controller.abort();
    };
  }, [open, loadPendingProposals]);

  const handleClose = () => {
    setMintedSecret(null);
    setMintError(null);
    setCopyFeedback(null);
    setCopyError(null);
    onClose();
  };

  const copyText = async (text: string, key: string) => {
    setCopyError(null);
    try {
      if (!navigator.clipboard?.writeText) {
        setCopyError("Clipboard access is unavailable in this browser. Copy the text manually.");
        return;
      }
      await navigator.clipboard.writeText(text);
      setCopyFeedback(key);
      setTimeout(() => {
        setCopyFeedback((current) => (current === key ? null : current));
      }, 2000);
    } catch (err) {
      setCopyError(err instanceof Error ? err.message : "Could not copy to clipboard.");
    }
  };

  const toggleToolset = (id: OptionalToolsetId) => {
    setSelectedToolsets((prev) => {
      if (prev.includes(id)) {
        return prev.filter((item) => item !== id);
      }
      if (prev.length >= MAX_CHOSEN_TOOLSETS) {
        return prev;
      }
      return [...prev, id];
    });
  };

  const toggleOp = (op: TokenOpId) => {
    setSelectedOps((prev) =>
      prev.includes(op) ? prev.filter((item) => item !== op) : [...prev, op]
    );
  };

  const handleMintToken = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setMintError("Enter a label for this agent token.");
      return;
    }

    const trimmedApp = appSlug.trim();
    const trimmedTable = tableId.trim();
    const orderedOps = TOKEN_OP_OPTIONS.map((o) => o.id).filter((op) => selectedOps.includes(op));

    if (limitToAppTable && (!trimmedApp || !trimmedTable || orderedOps.length === 0)) {
      setMintError("Enter an app slug, a table ID, and choose at least one operation to limit this token.");
      return;
    }

    setMinting(true);
    setMintError(null);
    setMintedSecret(null);

    try {
      const token = getAuthToken();
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const safeDays = Math.min(90, Math.max(1, Number(days) || 30));
      const payload: {
        label: string;
        days: number;
        kind: "agent";
        scope?: {
          apps: string[];
          tables: Record<string, TokenOpId[]>;
          toolsets: OptionalToolsetId[];
        };
      } = {
        label: trimmedLabel,
        days: safeDays,
        kind: "agent",
      };

      if (limitToAppTable) {
        payload.scope = {
          apps: [trimmedApp],
          tables: {
            [trimmedTable]: orderedOps,
          },
          toolsets: selectedToolsets,
        };
      }

      const res = await fetch(`${getBaseUrl()}/auth/tokens`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        let message = `Could not mint token (HTTP ${res.status})`;
        try {
          const body = await res.json();
          if (body && typeof body.error === "string" && body.error.trim()) {
            message = body.error;
          }
        } catch {
          // Response body was not JSON; keep HTTP status message.
          message = `Could not mint token (HTTP ${res.status} ${res.statusText})`.trim();
        }
        setMintError(message);
        return;
      }

      const data = await res.json();
      if (data && typeof data.token === "string") {
        // Store the raw secret in ephemeral React state only; never persist to localStorage.
        setMintedSecret(data.token);
        setLabel("");
      } else {
        setMintError("The server did not return a token secret.");
      }
    } catch (err) {
      setMintError(err instanceof Error ? err.message : "Could not reach the server to mint token.");
    } finally {
      setMinting(false);
    }
  };

  const oauthScopeList = selectedToolsets.map((t) => `mcp:${t}`).join(" ");
  const snippet = buildClientSnippet(activeClientTab, mcpUrl, selectedToolsets);

  return (
    <Drawer
      open={open}
      onClose={handleClose}
      title="Connect AI Tool (MCP)"
      size="lg"
      testId="mcp-connect-flyout"
      closeTestId="mcp-connect-flyout-close"
      actions={
        <span className="m3-mcp-pill text-[11px] py-1 px-2.5">
          MCP Live
        </span>
      }
    >
      <div className="space-y-6 text-xs">
        {/* Live MCP Endpoint Banner */}
        <section aria-label="Live MCP endpoint" className="m3-hero-surface p-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-primary)]">
                Live MCP Endpoint
              </div>
              <p className="text-xs leading-relaxed text-[var(--md-sys-color-on-surface-variant)]">
                Connect Claude Code, Codex, or your desktop AI app signed in as yourself. Scaffoldry runs no model.
              </p>
            </div>
            {eppn && (
              <span className="shrink-0 text-[10px] font-mono px-2.5 py-1 rounded-full bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/70 text-[var(--md-sys-color-on-surface-variant)]">
                {eppn}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/80 px-3 py-2">
            <code
              data-testid="mcp-endpoint-url"
              className="flex-1 min-w-0 font-mono text-xs text-[var(--md-sys-color-on-surface)] break-all"
            >
              {mcpUrl}
            </code>
            <button
              type="button"
              data-testid="mcp-copy-url-btn"
              onClick={() => void copyText(mcpUrl, "url")}
              className="m3-btn-tonal text-xs py-1 px-3 cursor-pointer shrink-0"
            >
              {copyFeedback === "url" ? "Copied" : "Copy URL"}
            </button>
          </div>

          {copyError && (
            <div
              role="alert"
              className="rounded-xl px-3 py-2 bg-[var(--md-sys-color-warn-container)] text-[var(--md-sys-color-on-warn-container)] text-xs font-medium"
            >
              {copyError}
            </div>
          )}
        </section>

        {/* Interactive Toolset Scope Picker */}
        <section aria-label="Toolset scope and agent token" className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[var(--md-sys-color-on-surface)] tracking-tight">
                MCP Toolsets &amp; Agent Token
              </h3>
              <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] mt-0.5">
                Choose up to 3 toolsets. Core is always included.
              </p>
            </div>
            <span
              data-testid="mcp-toolset-count"
              className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[var(--md-sys-color-mcp-container)] text-[var(--md-sys-color-on-mcp-container)] tabular-nums shrink-0"
            >
              {selectedToolsets.length} / {MAX_CHOSEN_TOOLSETS} chosen
            </span>
          </div>

          <fieldset className="space-y-2" data-testid="mcp-toolset-picker">
            <legend className="sr-only">MCP Toolsets</legend>
            <div className="grid grid-cols-1 gap-2">
              {visibleToolsets.map((toolset) => {
                const isCore = Boolean(toolset.alwaysOn);
                const isSelected = isCore || selectedToolsets.includes(toolset.id as OptionalToolsetId);
                const isDisabled = isCore || (!isSelected && selectedToolsets.length >= MAX_CHOSEN_TOOLSETS);

                return (
                  <label
                    key={toolset.id}
                    className={`flex items-start gap-3 rounded-2xl px-3.5 py-2.5 border transition-colors ${
                      isSelected
                        ? "bg-[var(--md-sys-color-mcp-container)]/55 border-[var(--md-sys-color-primary)]/50 text-[var(--md-sys-color-on-surface)]"
                        : "bg-[var(--md-sys-color-surface-container-low)] border-[var(--md-sys-color-outline-variant)]/70 text-[var(--md-sys-color-on-surface)]"
                    } ${isDisabled ? "opacity-65 cursor-not-allowed" : "cursor-pointer hover:border-[var(--md-sys-color-primary)]"}`}
                  >
                    <input
                      type="checkbox"
                      data-testid={`mcp-toolset-${toolset.id}`}
                      checked={isSelected}
                      disabled={isDisabled}
                      onChange={() => {
                        if (!isCore) {
                          toggleToolset(toolset.id as OptionalToolsetId);
                        }
                      }}
                      className="mt-0.5 h-4 w-4 rounded accent-[var(--md-sys-color-primary)]"
                    />
                    <div className="flex-1 min-w-0 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-xs text-[var(--md-sys-color-on-surface)]">
                          {toolset.name}
                        </span>
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface-variant)] border border-[var(--md-sys-color-outline-variant)]/60">
                          {isCore ? "Always on" : `${toolset.toolCount} ${toolset.toolCount === 1 ? "tool" : "tools"}`}
                        </span>
                      </div>
                      <p className="text-[11px] leading-snug text-[var(--md-sys-color-on-surface-variant)]">
                        {toolset.sentence}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>
          </fieldset>

          {mintError && (
            <div
              data-testid="mcp-mint-error"
              role="alert"
              className="rounded-2xl px-3.5 py-2.5 bg-[var(--md-sys-color-bad-container)] text-[var(--md-sys-color-on-bad-container)] text-xs font-medium"
            >
              {mintError}
            </div>
          )}

          {mintedSecret && (
            <div
              data-testid="mcp-minted-secret-box"
              role="status"
              className="rounded-2xl p-4 bg-[var(--md-sys-color-warn-container)]/85 border border-[var(--md-sys-color-warn)]/40 text-[var(--md-sys-color-on-warn-container)] space-y-2.5"
            >
              <div className="text-xs font-bold">
                Copy this token now. It is not shown again.
              </div>
              <div className="flex items-center gap-2">
                <input
                  data-testid="mcp-minted-secret-input"
                  aria-label="Minted agent token"
                  type="text"
                  readOnly
                  value={mintedSecret}
                  className="flex-1 min-w-0 px-3 py-1.5 rounded-xl bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-warn)]/40 font-mono text-xs text-[var(--md-sys-color-on-surface)] select-all"
                />
                <button
                  type="button"
                  data-testid="mcp-copy-secret-btn"
                  onClick={() => void copyText(mintedSecret, "secret")}
                  className="m3-btn-filled text-xs py-1.5 px-3.5 cursor-pointer shrink-0"
                >
                  {copyFeedback === "secret" ? "Copied" : "Copy token"}
                </button>
              </div>
            </div>
          )}

          <form
            data-testid="mcp-mint-token-form"
            onSubmit={handleMintToken}
            className="rounded-2xl p-3.5 bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/70 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[var(--md-sys-color-on-surface)]">
                {limitToAppTable
                  ? "Limited token (one app & table + chosen toolsets)"
                  : "Personal agent token (your current access)"}
              </span>
              <label className="inline-flex items-center gap-2 text-[11px] font-medium text-[var(--md-sys-color-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="mcp-limit-token-toggle"
                  checked={limitToAppTable}
                  onChange={(e) => {
                    setLimitToAppTable(e.target.checked);
                    setMintError(null);
                  }}
                  className="h-3.5 w-3.5 rounded accent-[var(--md-sys-color-primary)]"
                />
                <span>Limit token to one app &amp; table</span>
              </label>
            </div>

            {limitToAppTable && (
              <div
                data-testid="mcp-limit-scope-fields"
                className="rounded-xl p-3 bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/70 space-y-2.5"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <label
                      htmlFor="mcp-scope-app"
                      className="block text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]"
                    >
                      App slug
                    </label>
                    <input
                      id="mcp-scope-app"
                      type="text"
                      value={appSlug}
                      onChange={(e) => setAppSlug(e.target.value)}
                      placeholder="e.g. bio-lab-inventory"
                      className="w-full px-3 py-1.5 rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-xs font-mono text-[var(--md-sys-color-on-surface)] focus:outline-none focus:border-[var(--md-sys-color-primary)]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="mcp-scope-table"
                      className="block text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]"
                    >
                      Table ID
                    </label>
                    <input
                      id="mcp-scope-table"
                      type="text"
                      value={tableId}
                      onChange={(e) => setTableId(e.target.value)}
                      placeholder="e.g. specimens"
                      className="w-full px-3 py-1.5 rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-xs font-mono text-[var(--md-sys-color-on-surface)] focus:outline-none focus:border-[var(--md-sys-color-primary)]"
                    />
                  </div>
                </div>

                <fieldset className="space-y-1">
                  <legend className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
                    Allowed operations
                  </legend>
                  <div className="flex flex-wrap items-center gap-3">
                    {TOKEN_OP_OPTIONS.map((op) => (
                      <label
                        key={op.id}
                        className="inline-flex items-center gap-1.5 text-xs text-[var(--md-sys-color-on-surface)] cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={selectedOps.includes(op.id)}
                          onChange={() => toggleOp(op.id)}
                          className="h-3.5 w-3.5 rounded accent-[var(--md-sys-color-primary)]"
                        />
                        <span>{op.label}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              </div>
            )}

            <div className="flex flex-wrap items-end gap-2.5">
              <div className="flex-1 min-w-[160px] space-y-1">
                <label
                  htmlFor="mcp-token-label"
                  className="block text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]"
                >
                  Token label
                </label>
                <input
                  id="mcp-token-label"
                  type="text"
                  required
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="e.g. Claude Code, Codex CLI"
                  className="w-full px-3 py-1.5 rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] text-xs text-[var(--md-sys-color-on-surface)] focus:outline-none focus:border-[var(--md-sys-color-primary)]"
                />
              </div>

              <div className="w-24 space-y-1">
                <label
                  htmlFor="mcp-token-days"
                  className="block text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]"
                >
                  Expires in days
                </label>
                <input
                  id="mcp-token-days"
                  type="number"
                  min={1}
                  max={90}
                  value={days}
                  onChange={(e) => setDays(Math.min(90, Math.max(1, parseInt(e.target.value, 10) || 1)))}
                  className="w-full px-3 py-1.5 rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] text-xs text-[var(--md-sys-color-on-surface)] focus:outline-none focus:border-[var(--md-sys-color-primary)]"
                />
              </div>

              <button
                type="submit"
                data-testid="mcp-mint-token-btn"
                disabled={minting || !label.trim()}
                className="m3-btn-filled text-xs py-1.5 px-4 cursor-pointer"
              >
                {minting ? "Minting..." : "Mint token"}
              </button>
            </div>
          </form>
        </section>

        {/* Client Quick-Setup Tabs */}
        <section aria-label="Client quick setup" className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[var(--md-sys-color-on-surface)] tracking-tight">
                Client Quick-Setup
              </h3>
              <p className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] mt-0.5">
                OAuth scopes:{" "}
                <code className="font-mono text-[var(--md-sys-color-on-surface)]">
                  {oauthScopeList || "core only"}
                </code>
              </p>
            </div>
            <div role="tablist" aria-label="MCP client setup tabs" className="flex items-center gap-1">
              {CLIENT_TABS.map((tab) => {
                const active = activeClientTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveClientTab(tab.id)}
                    className={`px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                        : "bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/70 p-3 space-y-2">
            <pre
              data-testid="mcp-client-snippet"
              className="font-mono text-[11px] leading-relaxed text-[var(--md-sys-color-on-surface)] overflow-x-auto whitespace-pre-wrap break-all"
            >
              {snippet}
            </pre>
            <div className="flex justify-end">
              <button
                type="button"
                data-testid="mcp-copy-snippet-btn"
                onClick={() => void copyText(snippet, `snippet-${activeClientTab}`)}
                className="m3-btn-outlined text-xs py-1 px-3 cursor-pointer"
              >
                {copyFeedback === `snippet-${activeClientTab}` ? "Copied snippet" : "Copy snippet"}
              </button>
            </div>
          </div>
        </section>

        {/* Live AI-Drafted Proposals Waiting Review */}
        <section aria-label="Proposals waiting review" className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-[var(--md-sys-color-on-surface)] tracking-tight">
                Proposals Waiting Review
              </h3>
              {proposals.length > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] tabular-nums">
                  {proposals.length}
                </span>
              )}
            </div>
            {onNavigateToProposals && (
              <button
                type="button"
                data-testid="mcp-open-all-proposals-btn"
                onClick={() => {
                  handleClose();
                  onNavigateToProposals();
                }}
                className="m3-btn-text text-xs py-1 px-2.5 cursor-pointer"
              >
                Open review queue
              </button>
            )}
          </div>

          {proposalsLoading && (
            <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] px-1">
              Loading pending proposals...
            </p>
          )}

          {proposalsError && (
            <div
              data-testid="mcp-proposals-error"
              role="alert"
              className="rounded-2xl px-3.5 py-2.5 bg-[var(--md-sys-color-bad-container)] text-[var(--md-sys-color-on-bad-container)] text-xs flex items-center justify-between gap-3"
            >
              <span>{proposalsError}</span>
              <button
                type="button"
                onClick={() => void loadPendingProposals()}
                className="underline font-semibold cursor-pointer shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          {!proposalsLoading && !proposalsError && proposals.length === 0 && (
            <div className="rounded-2xl px-4 py-3 bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/60 text-xs text-[var(--md-sys-color-on-surface-variant)]">
              No proposals are waiting for your review right now.
            </div>
          )}

          {!proposalsLoading && !proposalsError && proposals.length > 0 && (
            <ul data-testid="mcp-pending-proposals" className="space-y-2">
              {proposals.map((proposal) => (
                <li
                  key={proposal.proposal_id}
                  className="m3-interactive-card p-3.5 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-semibold text-xs text-[var(--md-sys-color-on-surface)]">
                        {proposal.summary}
                      </div>
                      <div className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] flex flex-wrap items-center gap-1.5">
                        <span className="font-mono">{proposal.app_slug}</span>
                        <span>·</span>
                        <span>Proposed by {proposal.proposed_by}</span>
                      </div>
                    </div>
                    {proposal.tier && (
                      <span className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--md-sys-color-warn-container)] text-[var(--md-sys-color-on-warn-container)]">
                        {proposal.tier} · Needs confirmation
                      </span>
                    )}
                  </div>

                  {Array.isArray(proposal.reasons) && proposal.reasons.length > 0 && (
                    <p className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                      {proposal.reasons[0]}
                    </p>
                  )}

                  {onNavigateToProposals && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        data-testid={`mcp-review-proposal-${proposal.proposal_id}`}
                        onClick={() => {
                          handleClose();
                          onNavigateToProposals(proposal.proposal_id);
                        }}
                        className="m3-btn-tonal text-xs py-1 px-3 cursor-pointer"
                      >
                        Review proposal
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </Drawer>
  );
};
