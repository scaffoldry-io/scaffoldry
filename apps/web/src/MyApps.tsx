import React, { useMemo, useState } from "react";
import type { MyApp } from "./api";

interface MyAppsProps {
  apps: MyApp[];
  pinned: string[];
  onTogglePin: (slug: string) => void;
  onOpen: (slug: string) => void;
}

const HOW: Record<MyApp["scope"], string> = {
  admin: "Platform administrator access",
  workspace: "Through a workspace role",
  app: "Granted on this app only",
};

type ScopeFilter = "all" | MyApp["scope"];

const SCOPE_CHIPS: { value: ScopeFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "workspace", label: "Workspace" },
  { value: "app", label: "Direct access" },
  { value: "admin", label: "Admin" },
];

function Row({
  app,
  isPinned,
  onTogglePin,
  onOpen,
}: {
  app: MyApp;
  isPinned: boolean;
  onTogglePin: (s: string) => void;
  onOpen: (s: string) => void;
}) {
  return (
    <li className="m3-card rounded-2xl bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/70 hover:border-[var(--md-sys-color-outline)]/70 transition-colors px-5 py-4 flex items-start justify-between gap-4">
      <div className="min-w-0 space-y-1">
        <div className="text-sm font-semibold text-[var(--md-sys-color-on-surface)] truncate">
          {app.title}
        </div>
        {app.description && (
          <div className="text-xs text-[var(--md-sys-color-on-surface-variant)] line-clamp-2 leading-relaxed">
            {app.description}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
          {app.department && (
            <span className="font-medium text-[var(--md-sys-color-on-surface)]/80">
              {app.department}
            </span>
          )}
          <span className="px-2.5 py-0.5 rounded-full bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)] border border-[var(--md-sys-color-outline-variant)]/50">
            {HOW[app.scope]}
          </span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2 pt-0.5">
        <button
          type="button"
          aria-label={`${isPinned ? "Unpin" : "Pin"} ${app.title}`}
          aria-pressed={isPinned}
          onClick={() => onTogglePin(app.slug)}
          className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
            isPinned
              ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]"
              : "border border-[var(--md-sys-color-outline-variant)] text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-low)]"
          }`}
        >
          {isPinned ? "📌 Pinned" : "📍 Pin"}
        </button>
        <button
          type="button"
          aria-label={`Open ${app.title}`}
          onClick={() => onOpen(app.slug)}
          className="m3-btn-filled px-4 py-1.5 text-xs font-medium cursor-pointer"
        >
          Open
        </button>
      </div>
    </li>
  );
}

/** Every app the person can reach, pinned ones first. An app granted on its own appears here and nowhere else. */
export const MyApps: React.FC<MyAppsProps> = ({ apps, pinned, onTogglePin, onOpen }) => {
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("all");

  const filtered = useMemo(
    () => (scopeFilter === "all" ? apps : apps.filter((a) => a.scope === scopeFilter)),
    [apps, scopeFilter]
  );

  const pinnedApps = filtered.filter((a) => pinned.includes(a.slug));
  const others = filtered.filter((a) => !pinned.includes(a.slug));

  const availableScopes = useMemo(() => {
    const present = new Set(apps.map((a) => a.scope));
    return SCOPE_CHIPS.filter((c) => c.value === "all" || present.has(c.value));
  }, [apps]);

  return (
    <div data-testid="my-apps-view" className="p-4 md:p-6 max-w-4xl mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold text-[var(--md-sys-color-on-surface)] tracking-tight">
            My apps
          </h1>
          <p className="text-xs text-[var(--md-sys-color-on-surface-variant)]">
            The apps you can open, and how you can reach each one.
          </p>
        </div>

        {availableScopes.length > 2 && (
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter apps by access">
            {availableScopes.map((chip) => {
              const active = scopeFilter === chip.value;
              return (
                <button
                  key={chip.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setScopeFilter(chip.value)}
                  className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                      : "bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]"
                  }`}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {apps.length === 0 && (
        <div className="m3-card rounded-2xl p-8 text-center bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/70">
          <p className="text-sm text-[var(--md-sys-color-on-surface-variant)]">
            No apps yet. When someone gives you access to an app, it appears here.
          </p>
        </div>
      )}

      {pinnedApps.length > 0 && (
        <section data-testid="my-apps-pinned" className="space-y-2.5">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)] px-1">
            Pinned
          </h2>
          <ul className="space-y-2.5">
            {pinnedApps.map((a) => (
              <Row key={a.slug} app={a} isPinned onTogglePin={onTogglePin} onOpen={onOpen} />
            ))}
          </ul>
        </section>
      )}

      {others.length > 0 && (
        <section className="space-y-2.5">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)] px-1">
            {pinnedApps.length > 0 ? "All apps" : "Apps"}
          </h2>
          <ul className="space-y-2.5">
            {others.map((a) => (
              <Row key={a.slug} app={a} isPinned={false} onTogglePin={onTogglePin} onOpen={onOpen} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
};
