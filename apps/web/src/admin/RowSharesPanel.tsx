import { useCallback, useEffect, useState } from "react";
import { ConfirmAction, Drawer, EmptyState, ErrorState, Skeleton, StatusBadge } from "../ui";
import { RowShareAssessmentView } from "../RowShareDrawer";
import {
  apiErrorMessage,
  decideRowShare,
  listAppDatasets,
  listRowShares,
  withdrawRowShare,
  type AppDatasetSummary,
  type RowShare,
} from "../sharesAndSystemUsersApi";

const buttonClass =
  "px-2.5 py-1 text-xs font-medium rounded border border-gray-300 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50";

type ShareAction =
  | { kind: "approve"; share: RowShare }
  | { kind: "decline"; share: RowShare }
  | { kind: "withdraw"; share: RowShare };

function shortDate(iso: string): string {
  return iso.length >= 10 ? iso.slice(0, 10) : iso;
}

export function RowSharesPanel() {
  const [datasets, setDatasets] = useState<AppDatasetSummary[] | null>(null);
  const [datasetId, setDatasetId] = useState("");
  const [datasetsError, setDatasetsError] = useState<unknown>(null);

  const [pending, setPending] = useState<RowShare[] | null>(null);
  const [live, setLive] = useState<RowShare[] | null>(null);
  const [sharesError, setSharesError] = useState<unknown>(null);
  const [acting, setActing] = useState<ShareAction | null>(null);

  const loadDatasets = useCallback(async () => {
    setDatasetsError(null);
    try {
      const res = await listAppDatasets();
      setDatasets(res.datasets);
      setDatasetId((cur) => {
        if (cur && res.datasets.some((d) => d.id === cur)) return cur;
        return res.datasets[0]?.id ?? "";
      });
    } catch (err) {
      setDatasetsError(err);
      setDatasets([]);
    }
  }, []);

  useEffect(() => {
    void loadDatasets();
  }, [loadDatasets]);

  const loadShares = useCallback(async (id: string) => {
    if (!id) {
      setPending([]);
      setLive([]);
      return;
    }
    setSharesError(null);
    setPending(null);
    setLive(null);
    try {
      const [requestedRes, liveRes] = await Promise.all([
        listRowShares(id, { status: "Requested" }),
        listRowShares(id, { status: "Live" }),
      ]);
      setPending(requestedRes.shares);
      setLive(liveRes.shares);
    } catch (err) {
      setSharesError(err);
      setPending([]);
      setLive([]);
    }
  }, []);

  useEffect(() => {
    if (datasetId) {
      void loadShares(datasetId);
    }
  }, [datasetId, loadShares]);

  if (datasetsError !== null) {
    return (
      <div data-testid="row-shares-panel">
        <ErrorState error={datasetsError} message={apiErrorMessage(datasetsError)} onRetry={() => void loadDatasets()} />
      </div>
    );
  }
  if (datasets === null) {
    return (
      <div data-testid="row-shares-panel">
        <Skeleton rows={3} />
      </div>
    );
  }
  if (datasets.length === 0) {
    return (
      <div data-testid="row-shares-panel">
        <EmptyState
          title="No datasets available"
          description="Row shares belong to app datasets. You have no datasets to review right now."
        />
      </div>
    );
  }

  const actionMeta = acting
    ? acting.kind === "approve"
      ? {
          title: "Approve row share",
          verb: "Approve",
          target: "row share",
          consequence: `${acting.share.grantee} gains ${acting.share.access} access to ${acting.share.records.length} rows until ${shortDate(acting.share.expires_at)}.`,
        }
      : acting.kind === "decline"
        ? {
            title: "Decline row share",
            verb: "Decline",
            target: "row share",
            consequence: `${acting.share.grantee} does not gain access and the request closes.`,
          }
        : {
            title: acting.share.status === "Approved" ? "Revoke live row share" : "Withdraw row share request",
            verb: acting.share.status === "Approved" ? "Revoke" : "Withdraw",
            target: "row share",
            consequence:
              acting.share.status === "Approved"
                ? `${acting.share.grantee} loses access to these rows at once.`
                : "The pending request closes and will not be approved.",
          }
    : null;

  return (
    <div className="space-y-6" data-testid="row-shares-panel">
      <div className="max-w-md space-y-1">
        <label htmlFor="row-shares-dataset" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          Dataset
        </label>
        <select
          id="row-shares-dataset"
          value={datasetId}
          onChange={(e) => setDatasetId(e.target.value)}
          className="w-full text-sm rounded border border-gray-300 dark:border-gray-700 p-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
        >
          {datasets.map((d) => (
            <option key={d.id} value={d.id}>
              {`${d.app_title} / ${d.name}`}
            </option>
          ))}
        </select>
      </div>

      {sharesError !== null && (
        <ErrorState error={sharesError} message={apiErrorMessage(sharesError)} onRetry={() => void loadShares(datasetId)} />
      )}

      {pending === null || live === null ? (
        <Skeleton rows={3} />
      ) : (
        <>
          <section aria-label="Pending row share requests" className="space-y-3">
            <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200">Pending requests</h3>
            {pending.length === 0 ? (
              <EmptyState
                title="No pending row share requests"
                description="Requests that go beyond a person's default access appear here for steward review."
              />
            ) : (
              <div className="space-y-3">
                {pending.map((share) => (
                  <article
                    key={share.id}
                    data-testid={`row-share-pending-${share.id}`}
                    className="rounded-lg border border-gray-200 dark:border-gray-800 p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1 text-sm">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-gray-900 dark:text-gray-100">{share.grantee}</span>
                          <StatusBadge tone={share.kind === "restricted" ? "warn" : "info"} text={share.kind} />
                          <StatusBadge tone="neutral" text={share.access} />
                        </div>
                        <p className="text-xs text-gray-600 dark:text-gray-400">
                          Requested by {share.requested_by}. Expires {shortDate(share.expires_at)}. Fields:{" "}
                          {share.fields.join(", ")}.
                        </p>
                        <p className="text-sm text-gray-800 dark:text-gray-200">{share.justification}</p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          className={buttonClass}
                          onClick={() => setActing({ kind: "approve", share })}
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          className={buttonClass}
                          onClick={() => setActing({ kind: "decline", share })}
                        >
                          Decline
                        </button>
                        <button
                          type="button"
                          className={buttonClass}
                          onClick={() => setActing({ kind: "withdraw", share })}
                        >
                          Withdraw
                        </button>
                      </div>
                    </div>
                    <RowShareAssessmentView assessment={share.assessment} />
                  </article>
                ))}
              </div>
            )}
          </section>

          <section aria-label="Live row shares" className="space-y-3">
            <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200">Live shares</h3>
            {live.length === 0 ? (
              <EmptyState
                title="No live row shares"
                description="Approved shares that have not expired appear here and can be revoked early."
              />
            ) : (
              <div className="space-y-3">
                {live.map((share) => (
                  <article
                    key={share.id}
                    data-testid={`row-share-live-${share.id}`}
                    className="rounded-lg border border-gray-200 dark:border-gray-800 p-4 flex flex-wrap items-start justify-between gap-3 text-sm"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-gray-900 dark:text-gray-100">{share.grantee}</span>
                        <StatusBadge tone="ok" text="Active" />
                        <StatusBadge tone="neutral" text={share.access} />
                      </div>
                      <p className="text-xs text-gray-600 dark:text-gray-400">
                        {share.records.length} {share.records.length === 1 ? "row" : "rows"}. Fields:{" "}
                        {share.fields.join(", ")}. Expires {shortDate(share.expires_at)}.
                      </p>
                      <p className="text-xs text-gray-600 dark:text-gray-400">
                        Requested by {share.requested_by}. Approved by {share.decided_by ?? "steward"}.
                        {share.decision_note ? ` Note: ${share.decision_note}` : ""}
                      </p>
                    </div>
                    <button
                      type="button"
                      className={buttonClass}
                      aria-label={`Revoke share for ${share.grantee}`}
                      onClick={() => setActing({ kind: "withdraw", share })}
                    >
                      Revoke
                    </button>
                  </article>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      <Drawer
        open={acting !== null && actionMeta !== null}
        onClose={() => setActing(null)}
        title={actionMeta?.title ?? "Row share decision"}
      >
        {acting && actionMeta && (
          <ConfirmAction
            verb={actionMeta.verb}
            target={actionMeta.target}
            consequence={actionMeta.consequence}
            onConfirm={async (reason) => {
              if (acting.kind === "approve" || acting.kind === "decline") {
                await decideRowShare(acting.share.id, acting.kind, reason);
              } else {
                await withdrawRowShare(acting.share.id, reason);
              }
            }}
            onSuccess={() => {
              setActing(null);
              void loadShares(datasetId);
            }}
          />
        )}
      </Drawer>
    </div>
  );
}
