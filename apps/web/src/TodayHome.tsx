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
}

export const TodayHome: React.FC<TodayHomeProps> = ({
  personName,
  pendingDecisions,
  openTasks,
  quickApps,
  onOpenWork,
  onOpenApp,
  onOpenCommandPalette,
}) => {
  const totalWaiting = pendingDecisions + openTasks;
  const visibleApps = quickApps.slice(0, 4);

  return (
    <section
      data-testid="today-home"
      aria-label="Today summary"
      className="m3-card rounded-2xl p-5 md:p-6 bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/70 shadow-[var(--md-sys-elevation-1)] space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-primary)]">
            Today
          </div>
          <h2 className="text-lg font-semibold text-[var(--md-sys-color-on-surface)] tracking-tight">
            Welcome back, {personName}
          </h2>
          <p className="text-xs text-[var(--md-sys-color-on-surface-variant)]">
            {totalWaiting > 0
              ? `You have ${totalWaiting} ${totalWaiting === 1 ? "item" : "items"} waiting for your attention.`
              : "All caught up. Nothing is waiting on you right now."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="today-quick-jump-btn"
            onClick={onOpenCommandPalette}
            className="m3-btn-outlined text-xs px-3.5 py-1.5 cursor-pointer"
          >
            <span>Quick jump</span>
            <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded-full bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface-variant)]">
              ⌘K
            </kbd>
          </button>
          <button
            type="button"
            data-testid="today-open-work-btn"
            onClick={onOpenWork}
            className="m3-btn-tonal text-xs px-4 py-1.5 cursor-pointer"
          >
            Open My Work
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <button
          type="button"
          onClick={onOpenWork}
          className="text-left rounded-2xl px-4 py-3.5 bg-[var(--md-sys-color-surface-container-low)] hover:bg-[var(--md-sys-color-surface-container)] border border-[var(--md-sys-color-outline-variant)]/50 transition-colors cursor-pointer flex items-center justify-between gap-3"
        >
          <div>
            <div className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
              Pending decisions
            </div>
            <div
              data-testid="today-decisions-count"
              className="mt-0.5 text-xl font-semibold text-[var(--md-sys-color-on-surface)] tabular-nums"
            >
              {pendingDecisions}
            </div>
          </div>
          <span
            className={`px-2.5 py-1 rounded-full text-[11px] font-medium ${
              pendingDecisions > 0
                ? "bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)]"
                : "bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface-variant)]"
            }`}
          >
            {pendingDecisions > 0 ? "Needs review" : "Clear"}
          </span>
        </button>

        <button
          type="button"
          onClick={onOpenWork}
          className="text-left rounded-2xl px-4 py-3.5 bg-[var(--md-sys-color-surface-container-low)] hover:bg-[var(--md-sys-color-surface-container)] border border-[var(--md-sys-color-outline-variant)]/50 transition-colors cursor-pointer flex items-center justify-between gap-3"
        >
          <div>
            <div className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
              Open tasks
            </div>
            <div
              data-testid="today-tasks-count"
              className="mt-0.5 text-xl font-semibold text-[var(--md-sys-color-on-surface)] tabular-nums"
            >
              {openTasks}
            </div>
          </div>
          <span
            className={`px-2.5 py-1 rounded-full text-[11px] font-medium ${
              openTasks > 0
                ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]"
                : "bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface-variant)]"
            }`}
          >
            {openTasks > 0 ? "In queue" : "Clear"}
          </span>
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
                className="text-left rounded-2xl px-3.5 py-3 bg-[var(--md-sys-color-surface-container-low)] hover:bg-[var(--md-sys-color-secondary-container)]/50 border border-[var(--md-sys-color-outline-variant)]/50 transition-colors cursor-pointer min-w-0"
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
