import React, { useEffect, useMemo, useState } from "react";
import { Drawer, StatusBadge } from "./ui";
import {
  fetchAccessExplain,
  fetchAppSummary,
  summarizeAccessVerdict,
  type AppSummaryManifest,
  type NavigatorAccessExplanation,
  type NavigatorDataset,
} from "./navigatorApi";

export interface AppFlyoutSheetProps {
  open: boolean;
  appSlug: string | null;
  appTitle?: string;
  onClose: () => void;
  onOpenWorkspace?: (slug: string) => void;
  onSelectDataset?: (datasetId: string) => void;
  knownDatasets?: NavigatorDataset[];
}

type LoadBox<T> =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; data: T }
  | { status: "error"; message: string; httpStatus: number };

interface LinkedDatasetItem {
  id: string;
  name: string;
  kindLabel: string;
}

function defaultNavigateToWorkspace(slug: string) {
  if (typeof window === "undefined") return;
  const target = `/app/${encodeURIComponent(slug)}`;
  window.history.pushState(null, "", target);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export const AppFlyoutSheet: React.FC<AppFlyoutSheetProps> = ({
  open,
  appSlug,
  appTitle,
  onClose,
  onOpenWorkspace,
  onSelectDataset,
  knownDatasets = [],
}) => {
  const [appState, setAppState] = useState<LoadBox<AppSummaryManifest>>({ status: "idle" });
  const [permState, setPermState] = useState<LoadBox<NavigatorAccessExplanation>>({ status: "idle" });
  const [appRetry, setAppRetry] = useState(0);
  const [permRetry, setPermRetry] = useState(0);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  const [copyError, setCopyError] = useState<string | null>(null);

  useEffect(() => {
    setCopyState("idle");
    setCopyError(null);
  }, [appSlug, open]);

  useEffect(() => {
    if (!open || !appSlug) {
      setAppState({ status: "idle" });
      return;
    }
    const controller = new AbortController();
    let live = true;
    setAppState({ status: "loading" });

    fetchAppSummary(appSlug, controller.signal)
      .then((res) => {
        if (!live) return;
        if (res.ok) setAppState({ status: "ready", data: res.data });
        else setAppState({ status: "error", message: res.message, httpStatus: res.status });
      })
      .catch((err) => {
        if (!live) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setAppState({
          status: "error",
          message: err instanceof Error ? err.message : "Could not load application details.",
          httpStatus: 0,
        });
      });

    return () => {
      live = false;
      controller.abort();
    };
  }, [open, appSlug, appRetry]);

  useEffect(() => {
    if (!open || !appSlug) {
      setPermState({ status: "idle" });
      return;
    }
    const controller = new AbortController();
    let live = true;
    setPermState({ status: "loading" });

    fetchAccessExplain(`app:${appSlug}`, controller.signal)
      .then((res) => {
        if (!live) return;
        if (res.ok) setPermState({ status: "ready", data: res.data });
        else setPermState({ status: "error", message: res.message, httpStatus: res.status });
      })
      .catch((err) => {
        if (!live) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setPermState({
          status: "error",
          message: err instanceof Error ? err.message : "Could not load your permissions.",
          httpStatus: 0,
        });
      });

    return () => {
      live = false;
      controller.abort();
    };
  }, [open, appSlug, permRetry]);

  const manifest = appState.status === "ready" ? appState.data : null;
  const displayTitle = manifest?.title ?? appTitle ?? appSlug ?? "Application";
  const tables = useMemo(() => manifest?.tables ?? [], [manifest]);

  const stats = useMemo(() => {
    let fieldCount = 0;
    let sensitiveFieldCount = 0;
    for (const table of tables) {
      const fields = table.fields ?? [];
      fieldCount += fields.length;
      sensitiveFieldCount += fields.filter((f) => Boolean(f.ferpa_sensitive)).length;
    }
    return { tableCount: tables.length, fieldCount, sensitiveFieldCount };
  }, [tables]);

  const linkedDatasets = useMemo<LinkedDatasetItem[]>(() => {
    const byId = new Map<string, LinkedDatasetItem>();
    const knownById = new Map<string, NavigatorDataset>();
    for (const ds of knownDatasets) {
      knownById.set(ds.id, ds);
      if (ds.dataset_id) knownById.set(ds.dataset_id, ds);
    }

    for (const table of tables) {
      for (const field of table.fields ?? []) {
        if (field.linked_dataset_id && !byId.has(field.linked_dataset_id)) {
          const match = knownById.get(field.linked_dataset_id);
          byId.set(field.linked_dataset_id, {
            id: match?.id ?? field.linked_dataset_id,
            name: match?.name ?? field.label ?? field.linked_dataset_id,
            kindLabel: "Linked via field",
          });
        }
        if (field.link_target_app && field.link_target_table) {
          const match = knownDatasets.find(
            (ds) => ds.app_slug === field.link_target_app && ds.table_id === field.link_target_table,
          );
          if (match && !byId.has(match.id)) {
            byId.set(match.id, {
              id: match.id,
              name: match.name,
              kindLabel: "Linked table",
            });
          }
        }
      }
    }

    if (appSlug) {
      for (const ds of knownDatasets) {
        if (ds.app_slug === appSlug && !byId.has(ds.id)) {
          byId.set(ds.id, {
            id: ds.id,
            name: ds.name,
            kindLabel: "Hosted table",
          });
        }
      }
    }

    return Array.from(byId.values());
  }, [tables, knownDatasets, appSlug]);

  const verdict = useMemo(
    () => (permState.status === "ready" ? summarizeAccessVerdict(permState.data) : null),
    [permState],
  );

  const mcpPrompt = appSlug
    ? `Inspect and work with the "${displayTitle}" app (slug: ${appSlug}) via Scaffoldry MCP`
    : "";

  const handleCopyPrompt = async () => {
    try {
      if (!navigator.clipboard?.writeText) {
        setCopyState("error");
        setCopyError("Clipboard is unavailable in this browser.");
        return;
      }
      await navigator.clipboard.writeText(mcpPrompt);
      setCopyState("copied");
      setCopyError(null);
    } catch (err) {
      setCopyState("error");
      setCopyError(err instanceof Error ? err.message : "Could not write to clipboard.");
    }
  };

  const handleOpenWorkspace = () => {
    if (!appSlug) return;
    if (onOpenWorkspace) onOpenWorkspace(appSlug);
    else defaultNavigateToWorkspace(appSlug);
  };

  return (
    <Drawer
      open={open && Boolean(appSlug)}
      onClose={onClose}
      title={displayTitle}
      size="lg"
      testId="app-flyout-sheet"
      closeTestId="app-flyout-close"
    >
      <div className="space-y-5">
        {/* Expressive M3 Tonal Header Card */}
        <div
          className="rounded-2xl p-5 border border-[var(--md-sys-color-primary)]/25 space-y-4"
          style={{
            background:
              "linear-gradient(135deg, color-mix(in srgb, var(--md-sys-color-primary-container) 62%, var(--md-sys-color-surface-container-low)), var(--md-sys-color-surface-container-low))",
          }}
        >
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="space-y-1.5 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                {appSlug && (
                  <span className="font-mono text-[11px] px-2.5 py-0.5 rounded-full bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface-variant)] border border-[var(--md-sys-color-outline-variant)]/50">
                    {appSlug}
                  </span>
                )}
                {manifest?.department && (
                  <span className="text-[11px] px-2.5 py-0.5 rounded-full font-medium bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]">
                    {manifest.department}
                  </span>
                )}
                {manifest?.organization_code && (
                  <span className="font-mono text-[11px] px-2.5 py-0.5 rounded-full font-medium bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)]">
                    {manifest.organization_code}
                  </span>
                )}
                {manifest?.sealed && <StatusBadge tone="warn" text="Sealed boundary" />}
              </div>
              {manifest?.description && (
                <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] leading-relaxed">
                  {manifest.description}
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={handleOpenWorkspace}
              className="m3-btn-filled !py-2 !px-4 !text-xs shrink-0 cursor-pointer"
            >
              Open full workspace
            </button>
          </div>

          {appState.status === "ready" && (
            <div className="grid grid-cols-3 gap-2 pt-1">
              <div className="rounded-xl bg-[var(--md-sys-color-surface-container-lowest)]/90 px-3 py-2">
                <div className="text-[10px] uppercase tracking-wide text-[var(--md-sys-color-on-surface-variant)]">
                  Tables
                </div>
                <div className="text-sm font-semibold font-mono text-[var(--md-sys-color-on-surface)]">
                  {stats.tableCount}
                </div>
              </div>
              <div className="rounded-xl bg-[var(--md-sys-color-surface-container-lowest)]/90 px-3 py-2">
                <div className="text-[10px] uppercase tracking-wide text-[var(--md-sys-color-on-surface-variant)]">
                  Fields
                </div>
                <div className="text-sm font-semibold font-mono text-[var(--md-sys-color-on-surface)]">
                  {stats.fieldCount}
                </div>
              </div>
              <div className="rounded-xl bg-[var(--md-sys-color-surface-container-lowest)]/90 px-3 py-2">
                <div className="text-[10px] uppercase tracking-wide text-[var(--md-sys-color-on-surface-variant)]">
                  Protection
                </div>
                <div className="text-xs font-semibold text-[var(--md-sys-color-on-surface)] mt-0.5">
                  {stats.sensitiveFieldCount}{" "}
                  {stats.sensitiveFieldCount === 1 ? "sensitive field" : "sensitive fields"}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* App Manifest Section: Tables & Linked Datasets */}
        {appState.status === "loading" && (
          <div className="rounded-2xl p-4 bg-[var(--md-sys-color-surface-container-low)] text-xs text-[var(--md-sys-color-on-surface-variant)]">
            Loading application schema and linked datasets…
          </div>
        )}

        {appState.status === "error" && (
          <div
            role="alert"
            data-testid="flyout-app-error"
            className="rounded-2xl p-4 bg-[var(--md-sys-color-bad-container)] text-[var(--md-sys-color-on-bad-container)] text-xs space-y-2"
          >
            <p className="font-semibold">Could not load application summary</p>
            <p>{appState.message}</p>
            <button
              type="button"
              onClick={() => setAppRetry((n) => n + 1)}
              className="px-3 py-1 rounded-full bg-[var(--md-sys-color-bad)] text-[var(--md-sys-color-on-bad)] text-[11px] font-semibold cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {appState.status === "ready" && (
          <>
            {/* Tables & Field Counts */}
            <section className="rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/45 overflow-hidden">
              <div className="px-4 py-3 border-b border-[var(--md-sys-color-outline-variant)]/40 flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)]">
                  Tables ({tables.length})
                </h3>
                <span className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                  {stats.fieldCount} total fields
                </span>
              </div>
              {tables.length === 0 ? (
                <p className="p-4 text-xs text-[var(--md-sys-color-on-surface-variant)]">
                  No tables declared in this app manifest yet.
                </p>
              ) : (
                <div className="divide-y divide-[var(--md-sys-color-outline-variant)]/35">
                  {tables.map((table) => {
                    const count = table.fields?.length ?? 0;
                    const sensitive = (table.fields ?? []).filter((f) => Boolean(f.ferpa_sensitive)).length;
                    return (
                      <div
                        key={table.id}
                        className="px-4 py-3 flex items-center justify-between gap-2 bg-[var(--md-sys-color-surface-container-lowest)]/60"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[var(--md-sys-color-on-surface)] truncate">
                            {table.name}
                          </div>
                          <div className="font-mono text-[10px] text-[var(--md-sys-color-on-surface-variant)]">
                            {table.id}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface-variant)]">
                            {count} {count === 1 ? "field" : "fields"}
                          </span>
                          {sensitive > 0 && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[var(--md-sys-color-bad-container)] text-[var(--md-sys-color-on-bad-container)]">
                              🔒 {sensitive} sensitive
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Linked Datasets */}
            <section className="rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/45 p-4 space-y-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)]">
                Linked Datasets ({linkedDatasets.length})
              </h3>
              {linkedDatasets.length === 0 ? (
                <p className="text-xs text-[var(--md-sys-color-on-surface-variant)]">
                  This app does not link to external catalog datasets yet.
                </p>
              ) : (
                <div className="space-y-2">
                  {linkedDatasets.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`flyout-linked-dataset-${item.id}`}
                      onClick={() => onSelectDataset?.(item.id)}
                      className="w-full text-left px-3.5 py-2.5 rounded-xl bg-[var(--md-sys-color-surface-container-lowest)] hover:bg-[var(--md-sys-color-primary-container)]/40 border border-[var(--md-sys-color-outline-variant)]/50 transition-colors flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[var(--md-sys-color-on-surface)] truncate">
                          {item.name}
                        </div>
                        <div className="text-[10px] text-[var(--md-sys-color-on-surface-variant)] font-mono">
                          dataset:{item.id} · {item.kindLabel}
                        </div>
                      </div>
                      <span className="text-[11px] font-semibold text-[var(--md-sys-color-primary)] shrink-0">
                        View in Navigator ›
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {/* Live Your Permissions Card */}
        <section
          data-testid="flyout-permissions-card"
          className="rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/45 p-4 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)]">
              Your Permissions
            </h3>
            {appSlug && (
              <span className="font-mono text-[10px] text-[var(--md-sys-color-on-surface-variant)]">
                app:{appSlug}
              </span>
            )}
          </div>

          {permState.status === "loading" && (
            <p className="text-xs text-[var(--md-sys-color-on-surface-variant)]">
              Checking your access to this app…
            </p>
          )}

          {permState.status === "error" && (
            <div
              role="alert"
              data-testid="flyout-permissions-error"
              className="rounded-xl p-3 bg-[var(--md-sys-color-bad-container)] text-[var(--md-sys-color-on-bad-container)] text-xs space-y-2"
            >
              <p className="font-medium">{permState.message}</p>
              <button
                type="button"
                onClick={() => setPermRetry((n) => n + 1)}
                className="px-2.5 py-1 rounded-full bg-[var(--md-sys-color-bad)] text-[var(--md-sys-color-on-bad)] text-[11px] font-semibold cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {permState.status === "ready" && verdict && (
            <div className="space-y-2">
              <StatusBadge tone={verdict.tone} text={verdict.headline} />
              <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] leading-relaxed">
                {verdict.detail}
              </p>
              {verdict.pathLabel && (
                <p className="text-[11px] font-mono px-2.5 py-1 rounded-lg bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)]">
                  Path: {verdict.pathLabel}
                </p>
              )}
            </div>
          )}
        </section>

        {/* Use with AI (MCP) Quick Card */}
        <section
          data-testid="flyout-mcp-card"
          className="rounded-2xl bg-[var(--md-sys-color-tertiary-container)]/35 border border-[var(--md-sys-color-tertiary)]/25 p-4 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-tertiary-container)]">
              Use with AI (MCP)
            </h3>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)]">
              Governed MCP
            </span>
          </div>
          <p className="text-xs font-mono p-2.5 rounded-xl bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)] border border-[var(--md-sys-color-outline-variant)]/40 break-words">
            {mcpPrompt}
          </p>
          <div className="flex items-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={() => void handleCopyPrompt()}
              className="m3-btn-tonal !py-1.5 !px-3.5 !text-xs cursor-pointer"
            >
              Copy MCP prompt
            </button>
            {copyState !== "idle" && (
              <span
                role="status"
                aria-live="polite"
                className="text-[11px] font-medium text-[var(--md-sys-color-primary)]"
              >
                {copyState === "copied"
                  ? "Copied prompt to clipboard."
                  : copyError ?? "Clipboard unavailable."}
              </span>
            )}
          </div>
        </section>
      </div>
    </Drawer>
  );
};
