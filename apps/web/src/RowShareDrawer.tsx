import { useEffect, useState, type FormEvent } from "react";
import { Banner, Drawer, ErrorState, FormField, StatusBadge } from "./ui";
import {
  apiErrorMessage,
  dateInputToRfc3339,
  isRowShareDefaultNotice,
  requestRowShare,
  type RowShare,
  type RowShareAssessment,
  type RowShareRequestResponse,
  type RowShareUnusualFlag,
} from "./sharesAndSystemUsersApi";

const inputClass =
  "w-full text-sm rounded border border-gray-300 dark:border-gray-700 p-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100";

const UNUSUAL_LABELS: Record<RowShareUnusualFlag, string> = {
  write_access: "Write access",
  restricted_category: "Restricted category",
  longer_than_setting: "Longer than policy limit",
  many_rows: "Many rows",
  covers_every_field: "Covers every field",
  protected_field: "Protected field",
  short_justification: "Short justification",
};

export function RowShareAssessmentView({ assessment }: { assessment: RowShareAssessment }) {
  const { exposure, duration, unusual, narrative, advisory } = assessment;

  return (
    <section
      data-testid="row-share-assessment"
      aria-label="Server assessment"
      className="rounded-lg border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-900/50 p-3 space-y-3 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold text-gray-900 dark:text-gray-100">Server pre-check assessment</h4>
        <span className="text-xs text-gray-600 dark:text-gray-400">
          {`${duration.days} days (policy limit ${duration.max_days} days)`}
        </span>
      </div>

      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
        <div className="rounded border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 p-2">
          <dt className="text-gray-500 dark:text-gray-400">Total rows</dt>
          <dd className="font-semibold text-gray-900 dark:text-gray-100">{exposure.rows}</dd>
        </div>
        <div className="rounded border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 p-2">
          <dt className="text-gray-500 dark:text-gray-400">Inside default</dt>
          <dd className="font-semibold text-gray-900 dark:text-gray-100">{exposure.rows_inside_default}</dd>
        </div>
        <div className="rounded border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 p-2">
          <dt className="text-gray-500 dark:text-gray-400">Beyond default</dt>
          <dd className="font-semibold text-gray-900 dark:text-gray-100">{exposure.rows_beyond_default}</dd>
        </div>
        <div className="rounded border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 p-2">
          <dt className="text-gray-500 dark:text-gray-400">Restricted rows</dt>
          <dd className="font-semibold text-gray-900 dark:text-gray-100">{exposure.rows_restricted}</dd>
        </div>
      </dl>

      <div className="space-y-1">
        <div className="text-xs font-medium text-gray-700 dark:text-gray-300">Unusual flags</div>
        {unusual.length === 0 ? (
          <p className="text-xs text-gray-600 dark:text-gray-400">No unusual flags.</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {unusual.map((flag) => (
              <StatusBadge key={flag} tone="warn" text={UNUSUAL_LABELS[flag] ?? flag} />
            ))}
          </div>
        )}
      </div>

      {exposure.protected_fields.length > 0 && (
        <p className="text-xs text-gray-700 dark:text-gray-300">
          Protected fields: {exposure.protected_fields.join(", ")}
        </p>
      )}
      {exposure.categories.length > 0 && (
        <p className="text-xs text-gray-700 dark:text-gray-300">
          Categories: {exposure.categories.join(", ")}
        </p>
      )}
      {narrative && (
        <p className="text-xs text-gray-700 dark:text-gray-300">
          Note by {narrative.by}: {narrative.text}
        </p>
      )}
      <p className="text-xs text-gray-500 dark:text-gray-400">{advisory}</p>
    </section>
  );
}

export interface RowShareDrawerProps {
  open: boolean;
  onClose: () => void;
  datasetId: string;
  datasetLabel?: string;
  recordIds: string[];
  availableFields?: string[];
  onRequested?: (result: RowShareRequestResponse) => void;
}

function splitList(text: string): string[] {
  return text
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function RowShareDrawer({
  open,
  onClose,
  datasetId,
  datasetLabel,
  recordIds,
  availableFields,
  onRequested,
}: RowShareDrawerProps) {
  const [recordsText, setRecordsText] = useState(recordIds.join(", "));
  const [grantee, setGrantee] = useState("");
  const [access, setAccess] = useState<"read" | "write">("read");
  const [selectedFields, setSelectedFields] = useState<string[]>([]);
  const [fieldsText, setFieldsText] = useState("");
  const [justification, setJustification] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<RowShareRequestResponse | null>(null);

  const recordKey = recordIds.join(",");
  useEffect(() => {
    if (open) {
      setRecordsText(recordIds.join(", "));
      setError(null);
      setResult(null);
    }
  }, [open, recordKey, datasetId]);

  const hasFieldChoices = Array.isArray(availableFields) && availableFields.length > 0;
  const resolvedRecords = recordIds.length > 0 ? recordIds : splitList(recordsText);
  const resolvedFields = hasFieldChoices ? selectedFields : splitList(fieldsText);

  const toggleField = (field: string) => {
    setSelectedFields((prev) =>
      prev.includes(field) ? prev.filter((item) => item !== field) : [...prev, field],
    );
  };

  const canSubmit =
    !submitting &&
    resolvedRecords.length > 0 &&
    resolvedFields.length > 0 &&
    grantee.trim().length > 0 &&
    justification.trim().length > 0 &&
    expiryDate.trim().length > 0;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      const response = await requestRowShare(datasetId, {
        records: resolvedRecords,
        fields: resolvedFields,
        access,
        grantee: grantee.trim(),
        justification: justification.trim(),
        expires_at: dateInputToRfc3339(expiryDate),
      });
      setResult(response);
      onRequested?.(response);
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const title = datasetLabel ? `Request row share for ${datasetLabel}` : "Request row share";
  const storedShare: RowShare | null = result && !isRowShareDefaultNotice(result) ? result : null;

  return (
    <Drawer open={open} onClose={onClose} title={title} testId="row-share-drawer">
      <div className="space-y-4">
        {error !== null && <ErrorState error={error} message={apiErrorMessage(error)} />}

        {result && isRowShareDefaultNotice(result) && (
          <Banner kind="info" label="No share needed">
            {result.why}
          </Banner>
        )}

        {storedShare && (
          <div className="space-y-3">
            <Banner kind="info" label="Row share requested">
              <p>
                Request filed for {storedShare.grantee} ({storedShare.records.length}{" "}
                {storedShare.records.length === 1 ? "row" : "rows"}).
              </p>
              {storedShare.next && <p className="mt-1 text-xs">{storedShare.next}</p>}
            </Banner>
            <RowShareAssessmentView assessment={storedShare.assessment} />
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {recordIds.length > 0 ? (
            <div className="text-sm text-gray-700 dark:text-gray-300">
              <span className="font-medium">Records: </span>
              <span>{recordIds.join(", ")}</span>
            </div>
          ) : (
            <FormField
              id="row-share-records"
              label="Record IDs"
              hint="Enter one or more record IDs separated by commas."
              required
            >
              {(props) => (
                <input
                  {...props}
                  type="text"
                  className={inputClass}
                  value={recordsText}
                  onChange={(e) => setRecordsText(e.target.value)}
                  placeholder="rec-1, rec-2"
                />
              )}
            </FormField>
          )}

          <FormField
            id="row-share-grantee"
            label="Grantee"
            hint="Institutional email address of the person receiving access."
            required
          >
            {(props) => (
              <input
                {...props}
                type="text"
                className={inputClass}
                value={grantee}
                onChange={(e) => setGrantee(e.target.value)}
                placeholder="dana@state.edu"
              />
            )}
          </FormField>

          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium text-gray-700 dark:text-gray-300">Access level</legend>
            <div className="flex flex-wrap gap-4 text-sm text-gray-800 dark:text-gray-200">
              <label className="inline-flex items-center gap-2">
                <input
                  type="radio"
                  name="row-share-access"
                  value="read"
                  checked={access === "read"}
                  onChange={() => setAccess("read")}
                />
                Read only
              </label>
              <label className="inline-flex items-center gap-2">
                <input
                  type="radio"
                  name="row-share-access"
                  value="write"
                  checked={access === "write"}
                  onChange={() => setAccess("write")}
                />
                Read and write
              </label>
            </div>
          </fieldset>

          {hasFieldChoices ? (
            <fieldset className="space-y-1.5">
              <legend className="text-sm font-medium text-gray-700 dark:text-gray-300">
                Fields to share
              </legend>
              <div className="flex flex-wrap gap-3 text-sm text-gray-800 dark:text-gray-200">
                {availableFields.map((field) => (
                  <label key={field} className="inline-flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={selectedFields.includes(field)}
                      onChange={() => toggleField(field)}
                    />
                    <span>{field}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : (
            <FormField
              id="row-share-fields"
              label="Fields"
              hint="Field names separated by commas."
              required
            >
              {(props) => (
                <input
                  {...props}
                  type="text"
                  className={inputClass}
                  value={fieldsText}
                  onChange={(e) => setFieldsText(e.target.value)}
                  placeholder="student, status"
                />
              )}
            </FormField>
          )}

          <FormField
            id="row-share-justification"
            label="Justification"
            hint="Explain why this person needs temporary access (1 to 500 characters)."
            required
          >
            {(props) => (
              <textarea
                {...props}
                rows={3}
                maxLength={500}
                className={inputClass}
                value={justification}
                onChange={(e) => setJustification(e.target.value)}
                placeholder="State the operational reason for sharing these records."
              />
            )}
          </FormField>

          <FormField
            id="row-share-expiry"
            label="Expiry date"
            hint="Access closes automatically at the end of this date."
            required
          >
            {(props) => (
              <input
                {...props}
                type="date"
                className={inputClass}
                value={expiryDate}
                onChange={(e) => setExpiryDate(e.target.value)}
              />
            )}
          </FormField>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-2 text-sm font-medium rounded border border-gray-300 dark:border-gray-700 text-gray-700 dark:text-gray-200"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="px-4 py-2 text-sm font-medium rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {submitting ? "Submitting..." : "Request row share"}
            </button>
          </div>
        </form>
      </div>
    </Drawer>
  );
}
