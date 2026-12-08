import type { ReactNode } from "react";

export interface EmptyStateProps {
  title: string;
  description: string;
  action?: ReactNode;
}

export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center p-10 text-center bg-[var(--md-sys-color-surface-container-low)] rounded-3xl border border-dashed border-[var(--md-sys-color-outline-variant)]">
      <h3 className="text-base font-semibold tracking-tight text-[var(--md-sys-color-on-surface)]">
        {title}
      </h3>
      <p className="mt-1.5 text-sm leading-relaxed text-[var(--md-sys-color-on-surface-variant)] max-w-sm">
        {description}
      </p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
