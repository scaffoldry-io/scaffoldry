import React, { useEffect, useMemo, useState } from "react";
import { StatusBadge } from "./ui";
import {
  accessTargetForDataset,
  buildOrgPath,
  fetchAccessExplain,
  formatDiscoverability,
  isDatasetProtected,
  summarizeAccessVerdict,
  type ConnectedAppRef,
  type NavigatorAccessExplanation,
  type NavigatorDataset,
  type OrgTreeNode,
} from "./navigatorApi";

export interface DataConnectionMapProps {
  dataset: NavigatorDataset;
  orgs: OrgTreeNode[];
  connectedApps: ConnectedAppRef[];
  onOpenAppFlyout: (slug: string, title?: string) => void;
  onRequestAccess: () => void;
  onInspectSchema: () => void;
  onSelectOrg?: (orgId: string | null) => void;
}

type ExplainState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; data: NavigatorAccessExplanation }
  | { status: "error"; message: string; httpStatus: number };

function approxRowsLabel(d: NavigatorDataset): string {
  if (d.size?.label) return d.size.label;
  if (d.record_count !== null) {
    return `${d.record_count.toLocaleString()} ${d.record_count === 1 ? "row" : "rows"}`;
  }
  return "size not shown";
}

export const DataConnectionMap: React.FC<DataConnectionMapProps> = ({
  dataset,
  orgs,
  connectedApps,
  onOpenAppFlyout,
  onRequestAccess,
  onInspectSchema,
  onSelectOrg,
}) => {
  const explainTarget = useMemo(() => accessTargetForDataset(dataset), [dataset]);
  const [explainState, setExplainState] = useState<ExplainState>({ status: "idle" });
  const [retryCount, setRetryCount] = useState(0);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "error">("idle");
  const [copyError, setCopyError] = useState<string | null>(null);

  useEffect(() => {
    setCopyStatus("idle");
    setCopyError(null);
  }, [dataset.id]);

  useEffect(() => {
    if (!explainTarget) {
      setExplainState({ status: "idle" });
      return;
    }
    const controller = new AbortController();
    let live = true;
    setExplainState({ status: "loading" });

    fetchAccessExplain(explainTarget, controller.signal)
      .then((res) => {
        if (!live) return;
        if (res.ok) {
          setExplainState({ status: "ready", data: res.data });
        } else {
          setExplainState({
            status: "error",
            message: res.message,
            httpStatus: res.status,
          });
        }
      })
      .catch((err) => {
        if (!live) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setExplainState({
          status: "error",
          message: err instanceof Error ? err.message : "Could not load access explanation.",
          httpStatus: 0,
        });
      });

    return () => {
      live = false;
      controller.abort();
    };
  }, [explainTarget, retryCount]);

  const orgPath = useMemo(
    () => buildOrgPath(orgs, dataset.unit, dataset.organization),
    [orgs, dataset.unit, dataset.organization],
  );

  const isProtected = useMemo(() => isDatasetProtected(dataset), [dataset]);
  const restrictedFieldCount = useMemo(
    () => dataset.fields.filter((f) => Boolean(f.restricted)).length,
    [dataset.fields],
  );
  const verdict = useMemo(
    () => (explainState.status === "ready" ? summarizeAccessVerdict(explainState.data) : null),
    [explainState],
  );

  const originLabel = dataset.kind === "published" ? "Synced source" : "Local dataset";
  const discoverabilityLabel = formatDiscoverability(dataset.discoverability);
  const datasetCanonicalId = dataset.dataset_id ?? dataset.id;
  const mcpQuery = `Inspect dataset "${dataset.name}" (id: ${datasetCanonicalId}) via Scaffoldry MCP`;

  const handleCopyMcp = async () => {
    try {
      if (!navigator.clipboard?.writeText) {
        setCopyStatus("error");
        setCopyError("Clipboard is unavailable in this browser.");
        return;
      }
      await navigator.clipboard.writeText(mcpQuery);
      setCopyStatus("copied");
      setCopyError(null);
    } catch (err) {
      setCopyStatus("error");
      setCopyError(err instanceof Error ? err.message : "Could not write to clipboard.");
    }
  };

  // Compute SVG right-side connector paths: one curve per connected app + one curve to permissions lens
  const rightTargets = Math.max(1, connectedApps.length) + 1;
  const rightSvgHeight = Math.max(220, rightTargets * 72);
  const rightCenterY = rightSvgHeight / 2;
  const rightEndpoints = Array.from({ length: rightTargets }, (_, idx) =>
    Math.round(((idx + 0.5) / rightTargets) * rightSvgHeight),
  );

  const linkedAppCount = connectedApps.filter((a) => a.role === "linked").length;
  const showAdditionalUsedBy =
    typeof dataset.used_by_apps === "number" &&
    dataset.used_by_apps > 0 &&
    dataset.used_by_apps > linkedAppCount;

  return (
    <section
      aria-label="Visual dataset connection map"
      data-testid="data-connection-map"
      className="rounded-3xl border border-[var(--md-sys-color-outline-variant)]/55 p-5 md:p-6 shadow-[var(--md-sys-elevation-1)] relative overflow-hidden"
      style={{
        background:
          "radial-gradient(circle at 12% 10%, color-mix(in srgb, var(--md-sys-color-primary-container) 34%, transparent), transparent 46%), radial-gradient(circle at 88% 85%, color-mix(in srgb, var(--md-sys-color-tertiary-container) 32%, transparent), transparent 48%), var(--md-sys-color-surface-container-low)",
      }}
    >
      {/* Top Section Heading */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
        <div>
          <div className="flex items-center gap-2">
            <span
              className="w-2 h-2 rounded-full bg-[var(--md-sys-color-primary)]"
              aria-hidden="true"
            />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)]">
              Data Flow & Live Access Map
            </h3>
          </div>
          <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] mt-0.5">
            Where this dataset originates, how it is classified, and which apps connect to it.
          </p>
        </div>
        <span className="px-3 py-1 rounded-full text-[11px] font-medium bg-[var(--md-sys-color-surface-container-lowest)]/90 text-[var(--md-sys-color-on-surface-variant)] border border-[var(--md-sys-color-outline-variant)]/50">
          {originLabel}
        </span>
      </div>

      {/* 3-Column Visual Flow Diagram with Hand-Crafted SVG Bezier Lanes */}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_52px_minmax(0,1.25fr)_52px_minmax(0,1.05fr)] items-center gap-4 lg:gap-0">
        {/* LEFT COLUMN: Origin & Taxonomy */}
        <div
          data-testid="map-origin-card"
          className="rounded-2xl bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/55 p-4 space-y-3.5 shadow-[var(--md-sys-elevation-1)] self-stretch flex flex-col justify-between"
        >
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)]">
                Origin & Taxonomy
              </span>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[10px] font-semibold ${
                  dataset.kind === "published"
                    ? "bg-[var(--md-sys-color-info-container)] text-[var(--md-sys-color-on-info-container)]"
                    : "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]"
                }`}
              >
                {originLabel}
              </span>
            </div>

            {/* Organizational Hierarchy Path */}
            <div className="space-y-1">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--md-sys-color-on-surface-variant)]">
                Org Path
              </div>
              {orgPath.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1 text-xs">
                  {orgPath.map((node, index) => (
                    <React.Fragment key={node.id}>
                      {index > 0 && (
                        <span
                          aria-hidden="true"
                          className="text-[var(--md-sys-color-outline)] text-[11px]"
                        >
                          ›
                        </span>
                      )}
                      {onSelectOrg ? (
                        <button
                          type="button"
                          onClick={() => onSelectOrg(node.id)}
                          className="px-2 py-0.5 rounded-full bg-[var(--md-sys-color-surface-container-low)] hover:bg-[var(--md-sys-color-primary-container)] hover:text-[var(--md-sys-color-on-primary-container)] text-[var(--md-sys-color-on-surface)] font-medium transition-colors cursor-pointer text-[11px]"
                        >
                          {node.name}
                        </button>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface)] font-medium text-[11px]">
                          {node.name}
                        </span>
                      )}
                    </React.Fragment>
                  ))}
                </div>
              ) : (
                <p className="text-xs font-medium text-[var(--md-sys-color-on-surface)]">
                  {dataset.unit?.name ?? dataset.organization} · {dataset.department}
                </p>
              )}
            </div>

            {/* Steward Position Chip */}
            <div className="space-y-1">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--md-sys-color-on-surface-variant)]">
                Steward Position
              </div>
              <div
                data-testid="map-steward"
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/45 text-xs text-[var(--md-sys-color-on-surface)]"
              >
                <span aria-hidden="true">🛡️</span>
                <span className="font-medium">
                  {dataset.steward
                    ? dataset.steward.position ?? dataset.steward.position_key
                    : "No steward position set"}
                </span>
              </div>
            </div>

            {/* Sensitivity Categories & Floor */}
            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--md-sys-color-on-surface-variant)]">
                Sensitivity & Floor
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge
                  tone={isProtected ? "bad" : dataset.sensitivity_level === "Public" ? "ok" : "warn"}
                  text={dataset.sensitivity_level}
                />
                {dataset.categories?.map((cat) => (
                  <StatusBadge key={cat.id} tone="info" text={cat.name} />
                ))}
                {dataset.sensitivity_floor?.map((floor) => (
                  <StatusBadge key={`floor-${floor}`} tone="accent2" text={`Floor: ${floor}`} />
                ))}
              </div>
            </div>
          </div>

          {/* Discoverability Pill */}
          <div className="pt-2.5 border-t border-[var(--md-sys-color-outline-variant)]/40 flex items-center justify-between gap-2 text-[11px]">
            <span className="text-[var(--md-sys-color-on-surface-variant)]">Discoverability</span>
            <span className="px-2.5 py-0.5 rounded-full bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface)] font-medium">
              {discoverabilityLabel}
            </span>
          </div>
        </div>

        {/* SVG LANE 1: Origin -> Dataset Hero */}
        <svg
          data-testid="connection-map-svg"
          aria-hidden="true"
          viewBox="0 0 64 220"
          preserveAspectRatio="none"
          className="hidden lg:block w-full h-56 overflow-visible"
        >
          <path
            d="M 2 52 C 30 52, 34 110, 62 110"
            fill="none"
            stroke="var(--md-sys-color-primary)"
            strokeWidth="2"
            strokeOpacity="0.65"
          />
          <path
            d="M 2 110 C 26 110, 38 110, 62 110"
            fill="none"
            stroke="var(--md-sys-color-outline)"
            strokeWidth="1.5"
            strokeDasharray="4 4"
            strokeOpacity="0.7"
          />
          <path
            d="M 2 168 C 30 168, 34 110, 62 110"
            fill="none"
            stroke="var(--md-sys-color-tertiary)"
            strokeWidth="2"
            strokeOpacity="0.6"
          />
          <circle cx="2" cy="52" r="3.5" fill="var(--md-sys-color-primary)" />
          <circle cx="2" cy="110" r="3" fill="var(--md-sys-color-outline)" />
          <circle cx="2" cy="168" r="3.5" fill="var(--md-sys-color-tertiary)" />
          <circle cx="62" cy="110" r="4.5" fill="var(--md-sys-color-primary)" />
        </svg>

        {/* CENTER HERO NODE: The Dataset */}
        <div
          data-testid="map-dataset-hero"
          className="p-[1.5px] rounded-3xl shadow-[var(--md-sys-elevation-2)]"
          style={{
            background:
              "linear-gradient(135deg, var(--md-sys-color-primary), color-mix(in srgb, var(--md-sys-color-primary-container) 75%, var(--md-sys-color-tertiary)))",
          }}
        >
          <div className="rounded-[22px] bg-[var(--md-sys-color-surface-container-lowest)] p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div
                aria-hidden="true"
                className="w-10 h-10 rounded-2xl bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] flex items-center justify-center text-base font-bold shrink-0"
              >
                ◈
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h4 className="text-base font-semibold text-[var(--md-sys-color-on-surface)] tracking-tight leading-snug">
                    {dataset.name}
                  </h4>
                </div>
                <p className="font-mono text-[11px] text-[var(--md-sys-color-on-surface-variant)] mt-0.5 truncate">
                  dataset:{datasetCanonicalId}
                </p>
              </div>
            </div>

            <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] leading-relaxed">
              {dataset.description}
            </p>

            {/* Metric Trio */}
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-xl bg-[var(--md-sys-color-surface-container-low)] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wide text-[var(--md-sys-color-on-surface-variant)]">
                  Footprint
                </div>
                <div className="text-xs font-semibold font-mono text-[var(--md-sys-color-on-surface)] mt-0.5">
                  {approxRowsLabel(dataset)}
                </div>
              </div>
              <div className="rounded-xl bg-[var(--md-sys-color-surface-container-low)] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wide text-[var(--md-sys-color-on-surface-variant)]">
                  Schema
                </div>
                <div className="text-xs font-semibold font-mono text-[var(--md-sys-color-on-surface)] mt-0.5">
                  {dataset.fields.length} {dataset.fields.length === 1 ? "field" : "fields"}
                  {restrictedFieldCount > 0 ? ` (${restrictedFieldCount} hidden)` : ""}
                </div>
              </div>
              <div className="rounded-xl bg-[var(--md-sys-color-surface-container-low)] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wide text-[var(--md-sys-color-on-surface-variant)]">
                  Freshness
                </div>
                <div className="text-xs font-semibold text-[var(--md-sys-color-on-surface)] mt-0.5 truncate">
                  {dataset.freshness ? `Updated ${dataset.freshness}` : "Metadata live"}
                </div>
              </div>
            </div>

            {/* Quick Actions */}
            <div className="pt-1 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onRequestAccess}
                className="m3-btn-filled !py-2 !px-4 !text-xs cursor-pointer"
              >
                Request access
              </button>
              <button
                type="button"
                onClick={onInspectSchema}
                className="m3-btn-tonal !py-2 !px-3.5 !text-xs cursor-pointer"
              >
                Inspect schema
              </button>
              <button
                type="button"
                onClick={() => void handleCopyMcp()}
                className="m3-btn-outlined !py-1.5 !px-3.5 !text-xs cursor-pointer"
              >
                Copy MCP query
              </button>
            </div>

            {copyStatus !== "idle" && (
              <p
                role="status"
                aria-live="polite"
                className="text-[11px] font-medium text-[var(--md-sys-color-primary)]"
              >
                {copyStatus === "copied"
                  ? "Copied MCP query to clipboard."
                  : copyError ?? "Clipboard unavailable in this browser."}
              </p>
            )}
          </div>
        </div>

        {/* SVG LANE 2: Dataset Hero -> Connected Apps & Permissions */}
        <svg
          data-testid="connection-map-svg-right"
          aria-hidden="true"
          viewBox={`0 0 64 ${rightSvgHeight}`}
          preserveAspectRatio="none"
          className="hidden lg:block w-full h-56 overflow-visible"
        >
          {rightEndpoints.map((endY, idx) => {
            const isPermissionsCurve = idx === rightEndpoints.length - 1;
            const strokeColor = isPermissionsCurve
              ? verdict?.allowed === false
                ? "var(--md-sys-color-warn)"
                : "var(--md-sys-color-ok)"
              : "var(--md-sys-color-primary)";
            return (
              <g key={`right-curve-${idx}`}>
                <path
                  d={`M 2 ${rightCenterY} C 32 ${rightCenterY}, 32 ${endY}, 62 ${endY}`}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth={isPermissionsCurve ? "2" : "2.2"}
                  strokeOpacity={isPermissionsCurve ? "0.75" : "0.7"}
                  strokeDasharray={isPermissionsCurve ? "5 3" : undefined}
                />
                <circle cx="62" cy={endY} r="3.5" fill={strokeColor} />
              </g>
            );
          })}
          <circle cx="2" cy={rightCenterY} r="4.5" fill="var(--md-sys-color-primary)" />
        </svg>

        {/* RIGHT COLUMN: Connected Apps & Live Permissions Lens */}
        <div className="space-y-3 self-stretch flex flex-col justify-between">
          {/* Connected Apps */}
          <div
            data-testid="map-connected-apps"
            className="rounded-2xl bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/55 p-4 space-y-2.5 shadow-[var(--md-sys-elevation-1)]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)]">
                Connected Apps
              </span>
              {showAdditionalUsedBy && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]">
                  Used by {dataset.used_by_apps} {dataset.used_by_apps === 1 ? "app" : "apps"}
                </span>
              )}
            </div>

            {connectedApps.length > 0 ? (
              <div className="space-y-2">
                {connectedApps.map((app) => (
                  <button
                    key={app.slug}
                    type="button"
                    data-testid={`connected-app-${app.slug}`}
                    onClick={() => onOpenAppFlyout(app.slug, app.title)}
                    className="w-full text-left p-3 rounded-xl bg-[var(--md-sys-color-primary-container)]/35 hover:bg-[var(--md-sys-color-primary-container)]/65 border border-[var(--md-sys-color-primary)]/25 transition-all flex items-center justify-between gap-2.5 cursor-pointer group"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-semibold text-[var(--md-sys-color-on-surface)] truncate">
                          {app.title}
                        </span>
                        <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface-variant)]">
                          {app.role === "source" ? "Source app" : "Linked app"}
                        </span>
                      </div>
                      <div className="font-mono text-[10px] text-[var(--md-sys-color-on-surface-variant)] mt-0.5 truncate">
                        app:{app.slug}
                      </div>
                    </div>
                    <span className="text-xs font-semibold text-[var(--md-sys-color-primary)] shrink-0 group-hover:translate-x-0.5 transition-transform">
                      Inspect ›
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] leading-relaxed">
                {dataset.used_by_apps && dataset.used_by_apps > 0
                  ? `${dataset.used_by_apps} ${dataset.used_by_apps === 1 ? "application links" : "applications link"} to this dataset.`
                  : "No connected apps yet."}
              </p>
            )}
          </div>

          {/* Live Permissions & Access Lens */}
          <div
            data-testid="map-permissions-lens"
            className="rounded-2xl bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/55 p-4 space-y-2.5 shadow-[var(--md-sys-elevation-1)]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)]">
                Your access &amp; why
              </span>
              {explainTarget && (
                <span className="font-mono text-[10px] text-[var(--md-sys-color-on-surface-variant)] truncate max-w-[160px]">
                  {explainTarget}
                </span>
              )}
            </div>

            {!explainTarget && (
              <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] leading-relaxed">
                Catalog-governed dataset. Access requests route to{" "}
                <span className="font-medium text-[var(--md-sys-color-on-surface)]">
                  {dataset.steward
                    ? dataset.steward.position ?? dataset.steward.position_key
                    : "the institutional steward"}
                </span>
                .
              </p>
            )}

            {explainState.status === "loading" && (
              <p className="text-xs text-[var(--md-sys-color-on-surface-variant)]">
                Checking your live permissions…
              </p>
            )}

            {explainState.status === "error" && (
              <div
                role="alert"
                data-testid="permissions-lens-error"
                className="rounded-xl bg-[var(--md-sys-color-bad-container)] text-[var(--md-sys-color-on-bad-container)] p-3 text-xs space-y-2"
              >
                <p className="font-medium">{explainState.message}</p>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setRetryCount((c) => c + 1)}
                    className="px-2.5 py-1 rounded-full bg-[var(--md-sys-color-bad)] text-[var(--md-sys-color-on-bad)] text-[11px] font-semibold cursor-pointer"
                  >
                    Retry check
                  </button>
                  {explainState.httpStatus === 403 && (
                    <button
                      type="button"
                      onClick={onRequestAccess}
                      className="underline text-[11px] font-semibold cursor-pointer"
                    >
                      Ask for access
                    </button>
                  )}
                </div>
              </div>
            )}

            {explainState.status === "ready" && verdict && (
              <div className="space-y-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <StatusBadge tone={verdict.tone} text={verdict.headline} />
                </div>
                <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] leading-relaxed">
                  {verdict.detail}
                </p>
                {verdict.pathLabel && (
                  <p className="text-[11px] font-mono px-2.5 py-1 rounded-lg bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface)]">
                    Path: {verdict.pathLabel}
                  </p>
                )}
                {verdict.narrowingNote && (
                  <p className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                    {verdict.narrowingNote}
                  </p>
                )}
                {!verdict.allowed && (
                  <button
                    type="button"
                    onClick={onRequestAccess}
                    className="m3-btn-tonal !py-1.5 !px-3.5 !text-xs cursor-pointer"
                  >
                    Ask for access
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
