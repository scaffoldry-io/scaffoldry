import { useState } from "react";
import { apiClient, type AccessRequest, type AccessRequestBody } from "../api";
import { explainError } from "./explainError";

export interface ErrorStateProps {
  /** Give an error and the message, next step, code, and status come from it. */
  error?: unknown;
  message?: string;
  next?: string;
  code?: string;
  status?: number;
  onRetry?: () => void;
  details?: string;
}

/** What came of a request, in a sentence. */
function outcome(r: AccessRequest): string {
  if (r.status === "Approved")
    return r.route === "self"
      ? "Done. This session can now do it."
      : `You have access for ${r.days} days.`;
  if (r.status === "Waiting for person")
    return "Confirm the request in your requests before it goes on.";
  const who =
    r.waiting_on && r.waiting_on.length > 0 ? r.waiting_on.join(", ") : "an approver";
  return `Your request waits for ${who}.`;
}

/** The step after a refusal: ask for what was withheld. The server filled in the request; the person says why. */
function AskForAccess({ request }: { request: AccessRequestBody }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(request.reason);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [result, setResult] = useState<AccessRequest | null>(null);

  if (result) return <p className="mt-2 text-sm">{outcome(result)}</p>;
  if (!open) {
    return (
      <div className="mt-3">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="px-4 py-1.5 text-xs font-medium rounded-full bg-[var(--md-sys-color-bad)] text-[var(--md-sys-color-on-bad)] hover:brightness-110 transition shadow-[var(--md-sys-elevation-1)]"
        >
          Request access
        </button>
      </div>
    );
  }
  const send = async () => {
    setBusy(true);
    setFailure(null);
    try {
      setResult(await apiClient.fileAccessRequest({ ...request, reason }));
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "The request could not be sent.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-3 space-y-2.5 text-sm">
      <label className="block">
        <span className="text-xs font-medium">Why do you need it?</span>
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={2}
          maxLength={500}
          className="mt-1.5 w-full rounded-xl border border-[var(--md-sys-color-bad)]/40 bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)] p-2.5 text-sm focus:outline-none focus:border-[var(--md-sys-color-bad)]"
        />
      </label>
      <p className="text-xs">
        {request.role} access for {request.days} days.
      </p>
      {failure && <p className="text-xs font-medium">{failure}</p>}
      <button
        type="button"
        disabled={busy}
        onClick={() => void send()}
        className="px-4 py-1.5 text-xs font-medium rounded-full bg-[var(--md-sys-color-bad)] text-[var(--md-sys-color-on-bad)] hover:brightness-110 disabled:opacity-60 transition shadow-[var(--md-sys-elevation-1)]"
      >
        Send request
      </button>
    </div>
  );
}

export function ErrorState({
  error,
  message: givenMessage,
  next: givenNext,
  code: givenCode,
  status: givenStatus,
  onRetry,
  details,
}: ErrorStateProps) {
  const [showDetails, setShowDetails] = useState(false);
  const explained = error !== undefined ? explainError(error) : undefined;
  const message = givenMessage ?? explained?.message ?? "Something went wrong.";
  const next = givenNext ?? explained?.next;
  const failure = error as
    | { code?: string; status?: number; policy?: { rule?: string }; request?: AccessRequestBody }
    | undefined;
  // A denial whose policy is bound to a library rule links to the rule. The server gives an API address.
  const ruleAddress = failure?.policy?.rule;
  const policyRule = ruleAddress?.startsWith("/library/rules/")
    ? ruleAddress.replace("/library/rules/", "/policies/")
    : undefined;
  const code = givenCode ?? failure?.code;
  const status = givenStatus ?? failure?.status;

  return (
    <div
      role="alert"
      className="p-5 rounded-2xl bg-[var(--md-sys-color-bad-container)] border border-[var(--md-sys-color-bad)]/25 text-[var(--md-sys-color-on-bad-container)]"
    >
      <div className="flex items-start gap-3.5">
        <span
          className="text-[var(--md-sys-color-bad)] text-lg leading-none select-none mt-0.5 shrink-0"
          aria-hidden="true"
        >
          ⚠
        </span>
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-sm">{message}</p>
          {policyRule && (
            <p className="mt-1 text-sm">
              <a
                href={policyRule}
                className="underline text-[var(--md-sys-color-on-bad-container)] hover:opacity-80"
              >
                Read the rule behind this
              </a>
            </p>
          )}
          {next && (
            <p className="mt-1 text-sm opacity-90">
              {next}
            </p>
          )}
          {failure?.request && <AskForAccess request={failure.request} />}

          {(code || status !== undefined || details) && (
            <div className="mt-3">
              <button
                type="button"
                onClick={() => setShowDetails(!showDetails)}
                className="text-xs font-medium underline hover:opacity-80 transition-opacity"
              >
                {showDetails ? "Hide details" : "Details"}
              </button>
              {showDetails && (
                <div className="mt-2 text-xs font-mono bg-[var(--md-sys-color-surface-container-lowest)]/60 p-3 rounded-xl border border-[var(--md-sys-color-bad)]/25 space-y-1">
                  {status !== undefined && <div>Status: {status}</div>}
                  {code && <div>Code: {code}</div>}
                  {details && <div>{details}</div>}
                </div>
              )}
            </div>
          )}

          {onRetry && (
            <div className="mt-3.5">
              <button
                type="button"
                onClick={onRetry}
                className="px-4 py-1.5 text-xs font-medium rounded-full bg-[var(--md-sys-color-bad)] text-[var(--md-sys-color-on-bad)] hover:brightness-110 transition shadow-[var(--md-sys-elevation-1)]"
              >
                Retry
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
