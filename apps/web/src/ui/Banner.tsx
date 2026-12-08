import type { ReactNode } from "react";

export type BannerKind = "info" | "warning" | "error";

export interface BannerProps {
  kind: BannerKind;
  children: ReactNode;
  icon?: ReactNode;
  /** Names the banner for assistive technology when a page holds more than one. */
  label?: string;
}

export function Banner({ kind, children, icon, label }: BannerProps) {
  const role = kind === "error" ? "alert" : "status";

  const config = {
    info: {
      bg: "bg-[var(--md-sys-color-info-container)] border-[var(--md-sys-color-info)]/25 text-[var(--md-sys-color-on-info-container)]",
      defaultIcon: "ℹ",
    },
    warning: {
      bg: "bg-[var(--md-sys-color-warn-container)] border-[var(--md-sys-color-warn)]/25 text-[var(--md-sys-color-on-warn-container)]",
      defaultIcon: "⚠",
    },
    error: {
      bg: "bg-[var(--md-sys-color-bad-container)] border-[var(--md-sys-color-bad)]/25 text-[var(--md-sys-color-on-bad-container)]",
      defaultIcon: "✕",
    },
  }[kind];

  return (
    <div
      role={role}
      aria-label={label}
      className={`px-4 py-3.5 rounded-2xl border flex items-start gap-3 text-sm leading-relaxed ${config.bg}`}
    >
      <span className="font-semibold select-none mt-0.5 shrink-0" aria-hidden="true">
        {icon || config.defaultIcon}
      </span>
      <div className="flex-1 min-w-0">{children}</div>
    </div>
  );
}
