import type { ReactNode } from "react";

export interface FormFieldProps {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  required?: boolean;
  children: (inputProps: {
    id: string;
    "aria-describedby"?: string;
    "aria-invalid"?: boolean;
    required?: boolean;
  }) => ReactNode;
}

export function FormField({
  id,
  label,
  hint,
  error,
  required,
  children,
}: FormFieldProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(" ") || undefined;

  return (
    <div className="space-y-1.5">
      <label
        htmlFor={id}
        className="block text-sm font-medium text-[var(--md-sys-color-on-surface)]"
      >
        {label}
        {required && (
          <span className="text-[var(--md-sys-color-bad)] ml-1" aria-hidden="true">
            *
          </span>
        )}
      </label>
      {hint && (
        <p id={hintId} className="text-xs text-[var(--md-sys-color-on-surface-variant)]">
          {hint}
        </p>
      )}
      <div
        className={`[&_input]:rounded-xl [&_select]:rounded-xl [&_textarea]:rounded-xl [&_input]:border-[var(--md-sys-color-outline)] [&_select]:border-[var(--md-sys-color-outline)] [&_textarea]:border-[var(--md-sys-color-outline)] [&_input]:focus:border-[var(--md-sys-color-primary)] [&_select]:focus:border-[var(--md-sys-color-primary)] [&_textarea]:focus:border-[var(--md-sys-color-primary)] ${
          error
            ? "[&_input]:border-[var(--md-sys-color-bad)] [&_select]:border-[var(--md-sys-color-bad)] [&_textarea]:border-[var(--md-sys-color-bad)]"
            : ""
        }`}
      >
        {children({
          id,
          "aria-describedby": describedBy,
          "aria-invalid": Boolean(error),
          required,
        })}
      </div>
      {error && (
        <p id={errorId} className="text-xs font-medium text-[var(--md-sys-color-bad)]">
          {error}
        </p>
      )}
    </div>
  );
}
