export type BadgeTone =
  | "ok"
  | "warn"
  | "bad"
  | "neutral"
  | "info"
  | "accent1"
  | "accent2"
  | "accent3";

export interface StatusBadgeProps {
  tone: BadgeTone;
  text: string;
}

export function StatusBadge({ tone, text }: StatusBadgeProps) {
  const config = {
    ok: {
      style:
        "bg-[var(--md-sys-color-ok-container)] text-[var(--md-sys-color-on-ok-container)] border-[var(--md-sys-color-ok)]/25",
      icon: "●",
    },
    warn: {
      style:
        "bg-[var(--md-sys-color-warn-container)] text-[var(--md-sys-color-on-warn-container)] border-[var(--md-sys-color-warn)]/25",
      icon: "▲",
    },
    bad: {
      style:
        "bg-[var(--md-sys-color-bad-container)] text-[var(--md-sys-color-on-bad-container)] border-[var(--md-sys-color-bad)]/25",
      icon: "■",
    },
    neutral: {
      style:
        "bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface-variant)] border-[var(--md-sys-color-outline-variant)]",
      icon: "○",
    },
    info: {
      style:
        "bg-[var(--md-sys-color-info-container)] text-[var(--md-sys-color-on-info-container)] border-[var(--md-sys-color-info)]/25",
      icon: "ℹ",
    },
    accent1: {
      style:
        "bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] border-[var(--md-sys-color-primary)]/25",
      icon: "✦",
    },
    accent2: {
      style:
        "bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)] border-[var(--md-sys-color-tertiary)]/25",
      icon: "★",
    },
    accent3: {
      style:
        "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] border-[var(--md-sys-color-secondary)]/25",
      icon: "◆",
    },
  }[tone] || {
    style:
      "bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface-variant)] border-[var(--md-sys-color-outline-variant)]",
    icon: "○",
  };

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium tracking-wide border ${config.style}`}
    >
      <span aria-hidden="true" className="text-[10px] leading-none select-none">
        {config.icon}
      </span>
      <span>{text}</span>
    </span>
  );
}
