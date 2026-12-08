import { useEffect } from "react";
import { explainError } from "./explainError";

export type ToastTone = "success" | "error";

export interface ToastProps {
  tone: ToastTone;
  /** For a failure, give the error instead and the message and next step come from it. */
  error?: unknown;
  message?: string;
  onClose: () => void;
  autoDismissMs?: number;
}

export function Toast({
  tone,
  error,
  message: givenMessage,
  onClose,
  autoDismissMs = 4000,
}: ToastProps) {
  const explained = error !== undefined ? explainError(error) : undefined;
  const message =
    givenMessage ?? [explained?.message, explained?.next].filter(Boolean).join(" ");
  useEffect(() => {
    if (tone === "success" && autoDismissMs) {
      const timer = setTimeout(onClose, autoDismissMs);
      return () => clearTimeout(timer);
    }
  }, [tone, autoDismissMs, onClose]);

  const role = tone === "error" ? "alert" : "status";
  const ariaLive = tone === "error" ? "assertive" : "polite";

  return (
    <div
      role={role}
      aria-live={ariaLive}
      className={`fixed bottom-5 right-5 z-50 flex items-center gap-3 px-4 py-3.5 rounded-2xl shadow-[var(--md-sys-elevation-3)] border text-sm max-w-md ${
        tone === "error"
          ? "bg-[var(--md-sys-color-bad-container)] text-[var(--md-sys-color-on-bad-container)] border-[var(--md-sys-color-bad)]/30"
          : "bg-[var(--md-sys-color-ok-container)] text-[var(--md-sys-color-on-ok-container)] border-[var(--md-sys-color-ok)]/30"
      }`}
    >
      <span className="font-bold select-none shrink-0" aria-hidden="true">
        {tone === "error" ? "✕" : "✓"}
      </span>
      <span className="flex-1 leading-snug">{message}</span>
      <button
        type="button"
        onClick={onClose}
        aria-label="Dismiss notification"
        className="w-7 h-7 inline-flex items-center justify-center rounded-full hover:bg-[var(--md-sys-state-hover)] font-bold ml-1 select-none transition-colors"
      >
        ×
      </button>
    </div>
  );
}
