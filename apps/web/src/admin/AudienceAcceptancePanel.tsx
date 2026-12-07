import { useCallback, useEffect, useState } from "react";
import { Banner, ConfirmAction, Drawer, EmptyState, ErrorState, Skeleton } from "../ui";
import {
  acceptAudience,
  apiErrorMessage,
  listAppDatasets,
  listPendingAudience,
  type AppDatasetSummary,
  type PendingAudienceItem,
} from "../sharesAndSystemUsersApi";

const buttonClass =
  "px-2.5 py-1 text-xs font-medium rounded border border-gray-300 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50";

export function AudienceAcceptancePanel() {
  const [datasets, setDatasets] = useState<AppDatasetSummary[] | null>(null);
  const [datasetId, setDatasetId] = useState("");
  const [datasetsError, setDatasetsError] = useState<unknown>(null);

  const [pending, setPending] = useState<PendingAudienceItem[] | null>(null);
  const [pendingError, setPendingError] = useState<unknown>(null);
  const [accepting, setAccepting] = useState<PendingAudienceItem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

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

  const loadPending = useCallback(async (id: string) => {
    if (!id) {
      setPending([]);
      return;
    }
    setPendingError(null);
    setPending(null);
    try {
      const res = await listPendingAudience(id);
      setPending(res.pending);
    } catch (err) {
      setPendingError(err);
      setPending([]);
    }
  }, []);

  useEffect(() => {
    if (datasetId) {
      void loadPending(datasetId);
    }
  }, [datasetId, loadPending]);

  if (datasetsError !== null) {
    return (
      <div data-testid="audience-acceptance-panel">
        <ErrorState error={datasetsError} message={apiErrorMessage(datasetsError)} onRetry={() => void loadDatasets()} />
      </div>
    );
  }
  if (datasets === null) {
    return (
      <div data-testid="audience-acceptance-panel">
        <Skeleton rows={3} />
      </div>
    );
  }
  if (datasets.length === 0) {
    return (
      <div data-testid="audience-acceptance-panel">
        <EmptyState
          title="No datasets available"
          description="Pending receiving-unit audience acceptances appear here for datasets you steward."
        />
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="audience-acceptance-panel">
      <div className="max-w-md space-y-1">
        <label htmlFor="audience-dataset" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          Dataset
        </label>
        <select
          id="audience-dataset"
          value={datasetId}
          onChange={(e) => {
            setNotice(null);
            setDatasetId(e.target.value);
          }}
          className="w-full text-sm rounded border border-gray-300 dark:border-gray-700 p-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
        >
          {datasets.map((d) => (
            <option key={d.id} value={d.id}>
              {`${d.app_title} / ${d.name}`}
            </option>
          ))}
        </select>
      </div>

      {notice && (
        <Banner kind="info" label="Audience accepted">
          {notice}
        </Banner>
      )}

      {pendingError !== null && (
        <ErrorState error={pendingError} message={apiErrorMessage(pendingError)} onRetry={() => void loadPending(datasetId)} />
      )}

      {pending === null ? (
        <Skeleton rows={3} />
      ) : pending.length === 0 ? (
        <EmptyState
          title="No pending audience acceptances"
          description="Records waiting for a receiving unit's steward to accept access appear here."
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label="Pending audience acceptances">
            <thead>
              <tr className="text-left text-xs text-gray-500 border-b border-gray-200 dark:border-gray-800">
                <th className="py-2 pr-3">Record</th>
                <th className="py-2 pr-3">Audience field</th>
                <th className="py-2 pr-3">Receiving unit</th>
                <th className="py-2">Action</th>
              </tr>
            </thead>
            <tbody>
              {pending.map((item) => (
                <tr
                  key={`${item.record_id}-${item.field}-${item.unit}`}
                  className="border-b border-gray-200 dark:border-gray-800"
                >
                  <td className="py-2 pr-3 font-mono text-xs">{item.record_id}</td>
                  <td className="py-2 pr-3">{item.field}</td>
                  <td className="py-2 pr-3 font-mono text-xs">{item.unit}</td>
                  <td className="py-2">
                    <button
                      type="button"
                      className={buttonClass}
                      aria-label={`Accept ${item.unit} on ${item.record_id}`}
                      onClick={() => setAccepting(item)}
                    >
                      Accept
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Drawer
        open={accepting !== null}
        onClose={() => setAccepting(null)}
        title="Accept audience access"
      >
        {accepting && (
          <ConfirmAction
            verb="Accept"
            target="audience access"
            consequence={`People in unit ${accepting.unit} will gain access to record ${accepting.record_id} under the dataset's audience policy.`}
            onConfirm={async (reason) => {
              const res = await acceptAudience(datasetId, accepting.record_id, accepting.unit, reason);
              setNotice(
                `Accepted ${res.accepted_fields} ${res.accepted_fields === 1 ? "field" : "fields"} for unit ${res.unit} on record ${res.record_id}.`,
              );
            }}
            onSuccess={() => {
              setAccepting(null);
              void loadPending(datasetId);
            }}
          />
        )}
      </Drawer>
    </div>
  );
}
