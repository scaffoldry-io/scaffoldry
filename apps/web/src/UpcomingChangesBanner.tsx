import { useState, type FormEvent } from "react";
import {
  dataGovernanceApi,
  errorMessageOf,
  toUtcRfc3339,
  type LabelChangeException,
  type UpcomingLabelChange,
} from "./dataGovernanceApi";
import { Banner, Drawer, ErrorState, FormField, StatusBadge } from "./ui";

export interface UpcomingChangesBannerProps {
  changes: UpcomingLabelChange[];
  onExceptionSubmitted?: (changeId: string, exception: LabelChangeException) => void;
}

const inputClass =
  "w-full text-sm rounded border border-gray-300 dark:border-gray-700 p-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100";

export function UpcomingChangesBanner({ changes, onExceptionSubmitted }: UpcomingChangesBannerProps) {
  const [active, setActive] = useState<UpcomingLabelChange | null>(null);
  const [justification, setJustification] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [submitted, setSubmitted] = useState<Record<string, { status: string; expires_at: string }>>({});

  if (changes.length === 0) return null;

  const openDrawer = (change: UpcomingLabelChange) => {
    setActive(change);
    setJustification("");
    setExpiresAt("");
    setSubmitError(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!active || !justification.trim() || !expiresAt.trim() || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const created = await dataGovernanceApi.requestLabelChangeException(active.id, {
        justification: justification.trim(),
        expires_at: toUtcRfc3339(expiresAt, true),
      });
      setSubmitted((prev) => ({
        ...prev,
        [active.id]: { status: created.status, expires_at: created.expires_at },
      }));
      onExceptionSubmitted?.(active.id, created);
      setActive(null);
    } catch (err) {
      setSubmitError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-2" data-testid="upcoming-changes-banner">
      {changes.map((c) => {
        const currentException = submitted[c.id] ?? c.exception;
        return (
          <Banner key={c.id} kind="warning" label="Upcoming label change">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <p className="font-medium">{c.what}</p>
                <p className="text-xs opacity-90">
                  {`${c.days_left} ${c.days_left === 1 ? "day" : "days"} left. Effective ${c.effective_at}.`}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {currentException ? (
                  <StatusBadge
                    tone={currentException.status === "Approved" ? "ok" : "info"}
                    text={`Exception ${currentException.status.toLowerCase()} until ${currentException.expires_at.slice(0, 10)}`}
                  />
                ) : (
                  (c.you_lose_access || c.ask_for_an_exception) && (
                    <button
                      type="button"
                      onClick={() => openDrawer(c)}
                      className="px-3 py-1.5 text-xs font-semibold rounded bg-amber-900 text-white hover:bg-amber-800 dark:bg-amber-700 dark:hover:bg-amber-600 cursor-pointer"
                    >
                      Request exception
                    </button>
                  )
                )}
              </div>
            </div>
          </Banner>
        );
      })}

      <Drawer
        open={active !== null}
        onClose={() => setActive(null)}
        title="Request an exception"
        testId="request-exception-drawer"
      >
        {active && (
          <form onSubmit={handleSubmit} className="space-y-4 text-sm">
            <p className="text-gray-700 dark:text-gray-300">{active.what}</p>
            <p className="text-xs text-gray-500">
              A steward decides your request. An approved exception keeps your current access until the date you choose.
            </p>

            <FormField
              id="exception-justification"
              label="Justification"
              hint="Explain why you need to keep access after the effective date."
              required
            >
              {(props) => (
                <textarea
                  {...props}
                  rows={3}
                  maxLength={500}
                  value={justification}
                  onChange={(e) => setJustification(e.target.value)}
                  className={inputClass}
                />
              )}
            </FormField>

            <FormField
              id="exception-expires-at"
              label="Keep access until"
              hint="Choose a date after the change takes effect."
              required
            >
              {(props) => (
                <input
                  {...props}
                  type="date"
                  value={expiresAt}
                  onChange={(e) => setExpiresAt(e.target.value)}
                  className={inputClass}
                />
              )}
            </FormField>

            {submitError !== null && <ErrorState error={submitError} message={errorMessageOf(submitError)} />}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setActive(null)}
                className="px-3 py-1.5 text-sm rounded border border-gray-300 dark:border-gray-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !justification.trim() || !expiresAt.trim()}
                className="px-4 py-1.5 text-sm font-medium rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {submitting ? "Sending..." : "Submit exception request"}
              </button>
            </div>
          </form>
        )}
      </Drawer>
    </div>
  );
}
