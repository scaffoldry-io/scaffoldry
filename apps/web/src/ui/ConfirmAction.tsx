import { useState, type FormEvent } from "react";
import { ErrorState } from "./ErrorState";

export interface ConfirmActionProps {
  verb: string;
  target: string;
  consequence: string;
  audited?: boolean;
  requireReason?: boolean;
  onConfirm: (reason: string) => Promise<void>;
  onSuccess?: () => void;
}

export function ConfirmAction({
  verb,
  target,
  consequence,
  audited = true,
  requireReason = true,
  onConfirm,
  onSuccess,
}: ConfirmActionProps) {
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isValid = !requireReason || reason.trim().length > 0;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isValid || loading) return;

    setLoading(true);
    setError(null);
    try {
      await onConfirm(reason);
      onSuccess?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setLoading(false);
    }
  };

  const buttonLabel = `${verb} ${target}`;

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-4 rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/70 p-5"
    >
      <div className="text-sm text-[var(--md-sys-color-on-surface)]">
        <p className="leading-relaxed">{consequence}</p>
        {audited && (
          <p className="mt-1.5 text-xs text-[var(--md-sys-color-on-surface-variant)] font-medium">
            This is recorded in the audit ledger.
          </p>
        )}
      </div>

      {error && (
        <ErrorState
          message={error}
          onRetry={() => handleSubmit({ preventDefault: () => {} } as FormEvent)}
        />
      )}

      {requireReason && (
        <div className="space-y-1.5">
          <label
            htmlFor="confirm-reason"
            className="block text-xs font-medium text-[var(--md-sys-color-on-surface)]"
          >
            Reason for decision{" "}
            <span className="text-[var(--md-sys-color-bad)]">*</span>
          </label>
          <textarea
            id="confirm-reason"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            disabled={loading}
            placeholder="Explain the administrative or operational reason..."
            className="w-full text-sm rounded-xl border border-[var(--md-sys-color-outline)] p-3 bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)] placeholder:text-[var(--md-sys-color-on-surface-variant)] focus:outline-none focus:border-[var(--md-sys-color-primary)] disabled:opacity-50 transition-colors"
          />
        </div>
      )}

      <div className="flex justify-end gap-2 pt-1">
        <button
          type="submit"
          disabled={!isValid || loading}
          className="m3-btn-filled"
        >
          {loading && (
            <span
              className="inline-block w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin"
              aria-hidden="true"
            />
          )}
          <span>{buttonLabel}</span>
        </button>
      </div>
    </form>
  );
}
