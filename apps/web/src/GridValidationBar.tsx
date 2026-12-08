import React from "react";
import type { AppTable, FieldSpec } from "./types";
import {
  isAutoPopulatedField,
  isSensitiveField,
  isUnitField,
  type TableValidationReport,
} from "./gridValidation";

export interface GridValidationBarProps {
  report: TableValidationReport;
  table?: Pick<AppTable, "key" | "unit_field" | "unit_required" | "default_unit_id">;
  fields: FieldSpec[];
  activeIssueIndex?: number;
  onFocusIssue?: (recordId: string, fieldName: string, nextIndex: number) => void;
}

export const GridValidationBar: React.FC<GridValidationBarProps> = ({
  report,
  table,
  fields,
  activeIssueIndex = -1,
  onFocusIssue,
}) => {
  const keyFieldNames = table?.key?.fields ?? [];
  const keyLabels = keyFieldNames.map(
    (name) => fields.find((f) => f.name === name)?.label ?? name
  );
  const unitFields = fields.filter((f) => isUnitField(f, table));
  const sensitiveCount = fields.filter((f) => isSensitiveField(f)).length;
  const autoCount = fields.filter(
    (f) => isAutoPopulatedField(f) || f.default_value !== undefined || f.default !== undefined
  ).length;

  const hasAlerts = report.totalCount > 0;
  const hasErrors = report.errorCount > 0;
  const activeIssue =
    hasAlerts && activeIssueIndex >= 0 && activeIssueIndex < report.issues.length
      ? report.issues[activeIssueIndex]
      : report.issues[0];

  const handleJump = () => {
    if (!onFocusIssue || report.issues.length === 0) return;
    const nextIdx = (activeIssueIndex + 1) % report.issues.length;
    const target = report.issues[nextIdx];
    if (target?.recordId) {
      onFocusIssue(target.recordId, target.fieldName, nextIdx);
    }
  };

  return (
    <div
      data-testid="grid-validation-bar"
      className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 border-b border-[var(--md-sys-color-outline-variant)]/50 bg-[var(--md-sys-color-surface-container-low)]/75 text-xs"
    >
      {/* Validation status & jump-to-issue control */}
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        {!hasAlerts ? (
          <span
            role="status"
            data-testid="grid-validation-valid"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-semibold bg-[var(--md-sys-color-ok-container)] text-[var(--md-sys-color-on-ok-container)]"
          >
            <span aria-hidden="true">✓</span>
            <span>All rows valid</span>
          </span>
        ) : (
          <>
            <span
              role="status"
              data-testid="grid-validation-alerts"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-semibold ${
                hasErrors
                  ? "bg-[var(--md-sys-color-bad-container)] text-[var(--md-sys-color-on-bad-container)]"
                  : "bg-[var(--md-sys-color-warn-container)] text-[var(--md-sys-color-on-warn-container)]"
              }`}
            >
              <span aria-hidden="true">⚠</span>
              <span>
                {report.totalCount} validation {report.totalCount === 1 ? "alert" : "alerts"}
              </span>
            </span>

            {onFocusIssue && (
              <button
                type="button"
                data-testid="grid-jump-issue-btn"
                onClick={handleJump}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-medium bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] hover:brightness-95 cursor-pointer transition-all"
              >
                <span>Jump to next issue</span>
                <span aria-hidden="true">→</span>
              </button>
            )}

            {activeIssue && (
              <span
                className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] truncate max-w-md"
                title={activeIssue.message}
              >
                {activeIssue.message}
              </span>
            )}
          </>
        )}
      </div>

      {/* Subtle governance schema chips */}
      <div className="flex flex-wrap items-center gap-1.5">
        {keyLabels.length > 0 && (
          <span
            data-testid="grid-schema-chip-key"
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]"
            title={`Declared business key: ${keyLabels.join(", ")}`}
          >
            <span aria-hidden="true">🔑</span>
            <span>Key: {keyLabels.join(" + ")}</span>
          </span>
        )}

        {unitFields.length > 0 && (
          <span
            data-testid="grid-schema-chip-unit"
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--md-sys-color-info-container)] text-[var(--md-sys-color-on-info-container)]"
            title="Governed organization unit column"
          >
            <span aria-hidden="true">🏛</span>
            <span>
              Governed unit{table?.unit_required ? " (required)" : ""}
            </span>
          </span>
        )}

        {sensitiveCount > 0 && (
          <span
            data-testid="grid-schema-chip-sensitive"
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--md-sys-color-bad-container)]/75 text-[var(--md-sys-color-on-bad-container)]"
            title={`${sensitiveCount} sensitive ${sensitiveCount === 1 ? "field" : "fields"}`}
          >
            <span aria-hidden="true">🛡</span>
            <span>{sensitiveCount} sensitive</span>
          </span>
        )}

        {autoCount > 0 && (
          <span
            data-testid="grid-schema-chip-auto"
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)]"
            title={`${autoCount} auto-populated ${autoCount === 1 ? "field" : "fields"}`}
          >
            <span aria-hidden="true">✦</span>
            <span>{autoCount} auto-populated</span>
          </span>
        )}
      </div>
    </div>
  );
};
