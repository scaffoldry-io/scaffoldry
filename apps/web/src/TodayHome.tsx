import React from "react";
import type { MyApp } from "./api";

export interface TodayHomeProps {
  personName: string;
  pendingDecisions: number;
  openTasks: number;
  quickApps: MyApp[];
  onOpenWork: () => void;
  onOpenApp: (slug: string) => void;
  onOpenCommandPalette: () => void;
  roleLabel?: string;
  workspaceName?: string;
  onOpenDataNavigator?: () => void;
  onOpenMcpConnect?: () => void;
}

export const TodayHome: React.FC<TodayHomeProps> = ({
  personName,
  pendingDecisions,
  openTasks,
  quickApps,
  onOpenWork,
  onOpenApp,
  onOpenCommandPalette,
  roleLabel,
  workspaceName,
  onOpenDataNavigator,
  onOpenMcpConnect,
}) => {
  const totalWaiting = pendingDecisions + openTasks;
  const visibleApps = quickApps.slice(0, 4);

  const handleOpenDataNavigator = () => {
    if (onOpenDataNavigator) {
      onOpenDataNavigator();
      return;
    }
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("scaffoldry:navigate", { detail: "/datasets" }));
    }
  };

  const handleOpenMcpConnect = () => {
    if (onOpenMcpConnect) {
      onOpenMcpConnect();
      return;
    }
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("scaffoldry:open-mcp-flyout"));
    }
  };

  return (
    <section
      data-testid="today-home"
      aria-label="Today summary"
      className="m3-hero-surface p-5 md:p-6 space-y-5"
    >
      {/* Expressive Welcome Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-primary)]">
              Today
            </span>
            {roleLabel && (
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[var(--md-sys-color-surface-container-lowest)]/90 border border-[var(--md-sys-color-outline-variant)]/70 text-[var(--md-sys-color-on-surface-variant)]">
                {roleLabel}
              </span>
            )}
            {workspaceName && (
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]">
                {workspaceName}
              </span>
            )}
            <span
              className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold tabular-nums ${
                totalWaiting > 0
                  ? "bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)]"
                  : "bg-[var(--md-sys-color-ok-container)] text-[var(--md-sys-color-on-ok-container)]"
              }`}
            >
              {totalWaiting > 0 ? `${totalWaiting} waiting` : "All clear"}
            </span>
          </div>

          <h2 className="m3-display">
            Welcome back, {personName}
          </h2>

          <p className="text-xs text-[var(--md-sys-color-on-surface-variant)]">
            {totalWaiting > 0
              ? `You have ${totalWaiting} ${totalWaiting === 1 ? "item" : "items"} waiting for your attention.`
              : "All caught up. Nothing is waiting on you right now."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="today-open-work-btn"
            onClick={onOpenWork}
            className="m3-btn-filled text-xs px-4 py-1.5 cursor-pointer"
          >
            Open My Work
          </button>
        </div>
      </div>

      {/* Expressive Quick-Action Command Tiles */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          data-testid="today-open-data-navigator-btn"
          onClick={handleOpenDataNavigator}
          className="m3-interactive-card text-left px-4 py-3.5 cursor-pointer flex flex-col justify-between gap-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-primary)]">
              Catalog
            </span>
            <span
              aria-hidden="true"
              className="w-7 h-7 rounded-full bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] inline-flex items-center justify-center text-xs font-bold"
            >
              #
            </span>
          </div>
          <div>
            <div className="text-sm font-semibold text-[var(--md-sys-color-on-surface)]">
              Open Data Navigator
            </div>
            <div className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] mt-0.5">
              Taxonomy, apps &amp; permissions
            </div>
          </div>
        </button>

        <button
          type="button"
          data-testid="today-connect-mcp-btn"
          onClick={handleOpenMcpConnect}
          className="m3-interactive-card text-left px-4 py-3.5 cursor-pointer flex flex-col justify-between gap-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="m3-mcp-pill text-[10px] py-0.5 px-2">
              MCP Native
            </span>
            <svg
              className="w-4 h-4 text-[var(--md-sys-color-primary)] shrink-0"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          </div>
          <div>
            <div className="text-sm font-semibold text-[var(--md-sys-color-on-surface)]">
              Connect AI Tool (MCP)
            </div>
            <div className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] mt-0.5">
              Scoped tokens, endpoint &amp; proposals
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={onOpenWork}
          className="m3-interactive-card text-left px-4 py-3.5 cursor-pointer flex flex-col justify-between gap-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
              Pending decisions
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                pendingDecisions > 0
                  ? "bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)]"
                  : "bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface-variant)]"
              }`}
            >
              {pendingDecisions > 0 ? "Needs review" : "Clear"}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <div
              data-testid="today-decisions-count"
              className="text-2xl font-bold text-[var(--md-sys-color-on-surface)] tabular-nums"
            >
              {pendingDecisions}
            </div>
            <span className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
              Open tasks:{" "}
              <strong
                data-testid="today-tasks-count"
                className="font-semibold text-[var(--md-sys-color-on-surface)] tabular-nums"
              >
                {openTasks}
              </strong>
            </span>
          </div>
        </button>

        <button
          type="button"
          data-testid="today-quick-jump-btn"
          onClick={onOpenCommandPalette}
          className="m3-interactive-card text-left px-4 py-3.5 cursor-pointer flex flex-col justify-between gap-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
              Navigation
            </span>
            <kbd className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface-variant)]">
              ⌘K
            </kbd>
          </div>
          <div>
            <div className="text-sm font-semibold text-[var(--md-sys-color-on-surface)]">
              Quick jump
            </div>
            <div className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] mt-0.5">
              Search screens, apps &amp; controls
            </div>
          </div>
        </button>
      </div>

      {visibleApps.length > 0 && (
        <div data-testid="today-quick-apps" className="space-y-2.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)]">
            Quick launch
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {visibleApps.map((app) => (
              <button
                key={app.slug}
                type="button"
                aria-label={`Open ${app.title}`}
                onClick={() => onOpenApp(app.slug)}
                className="m3-interactive-card text-left px-3.5 py-3 cursor-pointer min-w-0"
              >
                <div className="text-xs font-semibold text-[var(--md-sys-color-on-surface)] truncate">
                  {app.title}
                </div>
                {app.department && (
                  <div className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] truncate mt-0.5">
                    {app.department}
                  </div>
                )}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
