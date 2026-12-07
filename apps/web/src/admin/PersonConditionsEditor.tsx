import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Banner, ConfirmAction, EmptyState, ErrorState, FormField, Skeleton, StatusBadge } from "../ui";
import {
  apiErrorMessage,
  getPersonConditions,
  setPersonCondition,
  type PersonConditionsResponse,
} from "../sharesAndSystemUsersApi";

const inputClass =
  "w-full text-sm rounded border border-gray-300 dark:border-gray-700 p-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100";

const buttonClass =
  "px-2.5 py-1 text-xs font-medium rounded border border-gray-300 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50";

export interface PersonConditionsEditorProps {
  eppn: string;
  personName?: string;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function PersonConditionsEditor({ eppn, personName }: PersonConditionsEditorProps) {
  const [data, setData] = useState<PersonConditionsResponse | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [conditionId, setConditionId] = useState("");
  const [until, setUntil] = useState("");
  const [owner, setOwner] = useState("");
  const [source, setSource] = useState<"manual" | "sync">("manual");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [clearingId, setClearingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    setData(null);
    try {
      setData(await getPersonConditions(eppn));
    } catch (err) {
      setLoadError(err);
    }
  }, [eppn]);

  useEffect(() => {
    setClearingId(null);
    setSaveError(null);
    setNotice(null);
    void load();
  }, [load]);

  if (loadError !== null) {
    return (
      <div data-testid="person-conditions-editor">
        <ErrorState error={loadError} message={apiErrorMessage(loadError)} onRetry={() => void load()} />
      </div>
    );
  }
  if (data === null) {
    return (
      <div data-testid="person-conditions-editor">
        <Skeleton rows={3} />
      </div>
    );
  }

  const entries = Object.entries(data.conditions).sort(([a], [b]) => a.localeCompare(b));
  const today = todayIso();

  const canSave = !saving && conditionId.trim().length > 0 && until.trim().length > 0 && reason.trim().length > 0;

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setSaveError(null);
    setNotice(null);
    try {
      const id = conditionId.trim();
      const body = {
        until: until.trim(),
        ...(owner.trim() ? { owner: owner.trim() } : {}),
        source,
        reason: reason.trim(),
      };
      const updated = await setPersonCondition(eppn, id, body);
      setData(updated);
      setNotice(`Saved condition ${id} through ${until.trim()}.`);
      setConditionId("");
      setUntil("");
      setOwner("");
      setSource("manual");
      setReason("");
    } catch (err) {
      setSaveError(err);
    } finally {
      setSaving(false);
    }
  };

  const clearingSource = clearingId ? data.sources[clearingId] : undefined;

  return (
    <div className="space-y-6" data-testid="person-conditions-editor">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
          Condition expiry dates for {personName ?? eppn}
        </h3>
        <p className="text-xs text-gray-600 dark:text-gray-400">
          Each condition holds its last valid date. Changes are recorded in the audit ledger.
        </p>
      </div>

      {notice && (
        <Banner kind="info" label="Condition updated">
          {notice}
        </Banner>
      )}
      {saveError !== null && <ErrorState error={saveError} message={apiErrorMessage(saveError)} />}

      <section aria-label="Recorded conditions" className="space-y-2">
        {entries.length === 0 ? (
          <EmptyState
            title="No conditions recorded"
            description="Set a condition expiry date below when this person meets a policy condition."
          />
        ) : (
          <ul className="space-y-2">
            {entries.map(([id, date]) => {
              const meta = data.sources[id];
              const isLapsed = date < today;
              return (
                <li
                  key={id}
                  data-testid={`condition-row-${id}`}
                  className="rounded-lg border border-gray-200 dark:border-gray-800 p-3 flex flex-wrap items-start justify-between gap-3 text-sm"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-gray-900 dark:text-gray-100">{id}</span>
                      <span className="font-medium text-gray-900 dark:text-gray-100">{date}</span>
                      <StatusBadge tone={isLapsed ? "warn" : "ok"} text={isLapsed ? "Lapsed" : "Active"} />
                    </div>
                    {meta && (
                      <p className="text-xs text-gray-600 dark:text-gray-400">
                        {meta.owner ? `Owner: ${meta.owner}. ` : ""}
                        {meta.source ? `Source: ${meta.source}. ` : ""}
                        {meta.set_by ? `Set by ${meta.set_by}.` : ""}
                      </p>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className={buttonClass}
                      onClick={() => {
                        setConditionId(id);
                        setUntil(date);
                        setOwner(meta?.owner ?? "");
                        setSource(meta?.source === "sync" ? "sync" : "manual");
                        setClearingId(null);
                      }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className={buttonClass}
                      onClick={() => setClearingId(id)}
                    >
                      Clear
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {clearingId && (
        <div className="rounded-lg border border-gray-200 dark:border-gray-800 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-gray-900 dark:text-gray-100">Clear condition {clearingId}</h4>
            <button type="button" className={buttonClass} onClick={() => setClearingId(null)}>
              Cancel
            </button>
          </div>
          <ConfirmAction
            verb="Clear"
            target={clearingId}
            consequence={`Removes ${clearingId} from ${eppn}. Categories that require this condition will no longer admit them.`}
            onConfirm={async (clearReason) => {
              const updated = await setPersonCondition(eppn, clearingId, {
                until: null,
                ...(clearingSource?.owner ? { owner: clearingSource.owner } : {}),
                source: clearingSource?.source === "sync" ? "sync" : "manual",
                reason: clearReason.trim(),
              });
              setData(updated);
              setNotice(`Cleared condition ${clearingId}.`);
            }}
            onSuccess={() => {
              setClearingId(null);
            }}
          />
        </div>
      )}

      <form onSubmit={handleSave} className="rounded-lg border border-gray-200 dark:border-gray-800 p-4 space-y-3">
        <h4 className="text-sm font-semibold text-gray-900 dark:text-gray-100">Set condition date</h4>

        <FormField
          id="condition-id"
          label="Condition ID"
          hint="Must match an ID listed in sensitivity.conditions."
          required
        >
          {(props) => (
            <input
              {...props}
              type="text"
              className={inputClass}
              value={conditionId}
              onChange={(e) => setConditionId(e.target.value)}
              placeholder="ferpa_training"
            />
          )}
        </FormField>

        <FormField
          id="condition-until"
          label="Last day valid"
          hint="The final calendar day this condition holds."
          required
        >
          {(props) => (
            <input
              {...props}
              type="date"
              className={inputClass}
              value={until}
              onChange={(e) => setUntil(e.target.value)}
            />
          )}
        </FormField>

        <FormField
          id="condition-owner"
          label="Owner position"
          hint="Position key that maintains this condition. Leave blank to use the configured owner."
        >
          {(props) => (
            <input
              {...props}
              type="text"
              className={inputClass}
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
              placeholder="registrar"
            />
          )}
        </FormField>

        <FormField id="condition-source" label="Source" required>
          {(props) => (
            <select
              {...props}
              className={inputClass}
              value={source}
              onChange={(e) => setSource(e.target.value === "sync" ? "sync" : "manual")}
            >
              <option value="manual">Manual entry</option>
              <option value="sync">Synced record</option>
            </select>
          )}
        </FormField>

        <FormField id="condition-reason" label="Reason" required>
          {(props) => (
            <textarea
              {...props}
              rows={2}
              maxLength={500}
              className={inputClass}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Explain why this condition date is being recorded."
            />
          )}
        </FormField>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={!canSave}
            className="px-4 py-2 text-sm font-medium rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save condition"}
          </button>
        </div>
      </form>
    </div>
  );
}
