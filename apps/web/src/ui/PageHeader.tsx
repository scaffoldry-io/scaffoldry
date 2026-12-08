import type { ReactNode } from "react";

export interface PageHeaderProps {
  title: string;
  description: string;
  actions?: ReactNode;
}

export function PageHeader({ title, description, actions }: PageHeaderProps) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-6 mb-7 border-b border-[var(--md-sys-color-outline-variant)]/70">
      <div className="min-w-0">
        <h1 className="text-[1.625rem] leading-8 font-semibold tracking-tight text-[var(--md-sys-color-on-surface)]">
          {title}
        </h1>
        <p className="mt-1.5 text-sm leading-relaxed text-[var(--md-sys-color-on-surface-variant)]">
          {description}
        </p>
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">{actions}</div>
      )}
    </div>
  );
}
