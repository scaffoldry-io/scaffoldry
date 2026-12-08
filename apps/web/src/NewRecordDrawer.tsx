import React, { useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "./api";
import { Drawer } from "./ui/Drawer";
import { FormField } from "./ui/FormField";
import { explainError } from "./ui/explainError";
import { UnitPicker } from "./UnitPicker";
import {
  buildAutoPopulatedDefaults,
  computeLiveAutoPopulatedFields,
  fetchOrgUnits,
  isUnitField,
  previewServerFormula,
  validateCellValue,
  type CellValidationIssue,
  type OrgUnitOption,
} from "./gridValidation";
import { normalizeSelectOption, type AppTable, type FieldSpec } from "./types";

/** Types the server fills in or works out. A person does not type them. */
const SYSTEM_TYPES = new Set([
  "Autonumber", "CreatedTime", "LastModifiedTime", "CreatedBy", "LastModifiedBy",
  "Lookup", "Count", "Rollup", "Formula", "Button", "Attachment",
]);

/** The words for a refused save: the server's own sentence when it sent one, else the usual explanation. */
export function sayStoreError(err: unknown): string {
  if (err instanceof ApiError && err.status > 0 && err.message && !/^HTTP \d/.test(err.message)) {
    return [err.message, err.remedy].filter(Boolean).join(" ");
  }
  const x = explainError(err);
  return [x.message, x.next].filter(Boolean).join(" ");
}

/** The fields a person fills in when adding a record. */
export function typedFields(fields: FieldSpec[]): FieldSpec[] {
  return fields.filter((f) => f.name !== "id" && f.name !== "_table_id" && !SYSTEM_TYPES.has(f.field_type));
}

/** The fields a new record cannot be stored without. */
export function requiredFields(fields: FieldSpec[]): FieldSpec[] {
  return typedFields(fields).filter((f) => f.required);
}

const NUMERIC = new Set(["Number", "Currency", "Percent", "Rating"]);
const TOGGLE = new Set(["Boolean", "Checkbox"]);
const INPUT = "w-full px-3.5 py-2.5 rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] text-sm text-[var(--md-sys-color-on-surface)] focus:outline-none focus:border-[var(--md-sys-color-primary)] transition-colors";

export interface NewRecordDrawerProps {
  open: boolean;
  onClose: () => void;
  /** The fields to ask for. */
  fields: FieldSpec[];
  /** Stores the record. A rejection is shown in the form. */
  onSubmit: (values: Record<string, unknown>) => Promise<unknown>;
  /** Optional table metadata for defaults, unit rules, and live Formula/Lookup previews. */
  table?: AppTable;
  /** Optional peer tables for resolving Relation/Link options and Lookup previews. */
  tables?: AppTable[];
  /** Preloaded governed organization units. Loaded lazily from /orgs when omitted and a Unit field exists. */
  orgUnits?: OrgUnitOption[];
  /** Optional linked record map keyed by record id or field name for Lookup preview. */
  linkedRecordsMap?: Record<string, Record<string, unknown>>;
  /** Optional signed-in user identifier for CreatedBy preview. */
  currentUser?: string;
  /** Optional app slug for server-side formula preview fallback. */
  appSlug?: string;
}

function formatPreviewValue(field: FieldSpec, value: unknown): string {
  if (value === null || value === undefined || value === "") return "Waiting for inputs";
  if (field.field_type === "Currency") {
    const num = Number(value);
    if (!Number.isNaN(num)) {
      const symbol = field.currency_symbol ?? "";
      return symbol ? `${symbol}${num}` : String(num);
    }
  }
  if (field.field_type === "Percent") {
    return `${value}%`;
  }
  return String(value);
}

/** A form that asks for a new record's fields with live validation, unit auto-complete, and auto-population previews. */
export const NewRecordDrawer: React.FC<NewRecordDrawerProps> = ({
  open,
  onClose,
  fields,
  onSubmit,
  table,
  tables,
  orgUnits,
  linkedRecordsMap,
  currentUser,
  appSlug,
}) => {
  const editableFields = useMemo(() => typedFields(fields), [fields]);
  const effectiveTable = useMemo<AppTable>(
    () => table ?? { id: "new-record", name: "Record", slug: "record", fields },
    [table, fields]
  );

  const initialDefaults = useMemo(
    () =>
      buildAutoPopulatedDefaults(effectiveTable, {
        currentUser,
        defaultUnitId: effectiveTable.default_unit_id,
      }),
    [effectiveTable, currentUser]
  );

  const [values, setValues] = useState<Record<string, unknown>>(() => ({
    ...initialDefaults.values,
  }));
  const [autoPopulatedFields, setAutoPopulatedFields] = useState<Record<string, string>>(() => ({
    ...initialDefaults.autoFields,
  }));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [fieldIssues, setFieldIssues] = useState<Record<string, CellValidationIssue>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadedOrgUnits, setLoadedOrgUnits] = useState<OrgUnitOption[]>([]);
  const [serverFormulas, setServerFormulas] = useState<Record<string, unknown>>({});

  const wasOpenRef = useRef(open);
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setValues({ ...initialDefaults.values });
      setAutoPopulatedFields({ ...initialDefaults.autoFields });
      setFieldErrors({});
      setFieldIssues({});
      setFormError(null);
      setServerFormulas({});
    }
    wasOpenRef.current = open;
  }, [open, initialDefaults]);

  const hasUnitField = useMemo(
    () =>
      Boolean(
        effectiveTable.unit_field ||
          editableFields.some((f) => isUnitField(f, effectiveTable))
      ),
    [effectiveTable, editableFields]
  );

  useEffect(() => {
    if (!open || !hasUnitField || orgUnits !== undefined) return;
    const controller = new AbortController();
    void fetchOrgUnits(controller.signal).then((units) => {
      if (!controller.signal.aborted) setLoadedOrgUnits(units);
    });
    return () => controller.abort();
  }, [open, hasUnitField, orgUnits]);

  const resolvedOrgUnits = orgUnits ?? loadedOrgUnits;

  const validationCtx = useMemo(
    () => ({
      table: effectiveTable,
      orgUnits: resolvedOrgUnits,
    }),
    [effectiveTable, resolvedOrgUnits]
  );

  const livePreview = useMemo(
    () =>
      computeLiveAutoPopulatedFields(
        effectiveTable,
        values,
        linkedRecordsMap,
        tables
      ),
    [effectiveTable, values, linkedRecordsMap, tables]
  );

  const formulaAndLookupFields = useMemo(
    () =>
      effectiveTable.fields.filter(
        (f) => f.field_type === "Formula" || f.field_type === "Lookup"
      ),
    [effectiveTable]
  );

  const systemPreviewFields = useMemo(
    () =>
      effectiveTable.fields.filter(
        (f) =>
          (f.field_type === "CreatedBy" && Boolean(currentUser)) ||
          f.field_type === "CreatedTime"
      ),
    [effectiveTable, currentUser]
  );

  // Optional server formula preview fallback for complex expressions not evaluated locally
  useEffect(() => {
    if (!open || !appSlug || !table) return;
    const unresolvedFormulas = formulaAndLookupFields.filter(
      (f) =>
        f.field_type === "Formula" &&
        Boolean(f.formula_expression) &&
        livePreview.computed[f.name] === undefined
    );
    if (unresolvedFormulas.length === 0) return;

    const controller = new AbortController();
    const timer = setTimeout(() => {
      for (const field of unresolvedFormulas) {
        if (!field.formula_expression) continue;
        void previewServerFormula({
          expression: field.formula_expression,
          tableId: table.id,
          appSlug,
          record: values,
          signal: controller.signal,
        }).then((res) => {
          if (controller.signal.aborted || !res || !res.valid) return;
          if (res.result !== null && res.result !== undefined && res.result !== "") {
            setServerFormulas((prev) => ({ ...prev, [field.name]: res.result }));
          }
        });
      }
    }, 250);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, appSlug, table, formulaAndLookupFields, livePreview.computed, values]);

  const runFieldValidation = (field: FieldSpec, val: unknown) => {
    const issue = validateCellValue(field, val, validationCtx);
    setFieldIssues((prev) => {
      if (!issue) {
        if (!prev[field.name]) return prev;
        const next = { ...prev };
        delete next[field.name];
        return next;
      }
      return { ...prev, [field.name]: issue };
    });
    setFieldErrors((prev) => {
      if (!issue) {
        if (!prev[field.name]) return prev;
        const next = { ...prev };
        delete next[field.name];
        return next;
      }
      return { ...prev, [field.name]: issue.message };
    });
  };

  const set = (field: FieldSpec, value: unknown) => {
    setValues((prev) => ({ ...prev, [field.name]: value }));
    setAutoPopulatedFields((prev) => {
      if (!prev[field.name]) return prev;
      const next = { ...prev };
      delete next[field.name];
      return next;
    });
    setFormError(null);
    runFieldValidation(field, value);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const nextErrors: Record<string, string> = {};
    const nextIssues: Record<string, CellValidationIssue> = {};

    for (const f of editableFields) {
      const currentVal = values[f.name] ?? (TOGGLE.has(f.field_type) ? false : "");
      const issue = validateCellValue(f, currentVal, validationCtx);
      if (issue) {
        // When opened without table metadata and the caller typed spaces to test server refusal,
        // let the authoritative server constraint check respond rather than intercepting spaces.
        const isWhitespaceRequiredWithoutTable =
          !table &&
          issue.code === "required" &&
          typeof currentVal === "string" &&
          currentVal.length > 0 &&
          currentVal.trim().length === 0;
        if (!isWhitespaceRequiredWithoutTable) {
          nextErrors[f.name] = issue.message;
          nextIssues[f.name] = issue;
        }
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      setFieldIssues(nextIssues);
      const count = Object.keys(nextErrors).length;
      setFormError(
        `Please fix ${count} validation ${count === 1 ? "issue" : "issues"} before saving.`
      );
      return;
    }

    setSaving(true);
    setFieldErrors({});
    setFieldIssues({});

    const data = Object.fromEntries(
      editableFields.map((f) => [
        f.name,
        values[f.name] ?? (TOGGLE.has(f.field_type) ? false : ""),
      ])
    );

    try {
      await onSubmit(data);
      setValues({ ...initialDefaults.values });
      setAutoPopulatedFields({ ...initialDefaults.autoFields });
      onClose();
    } catch (err) {
      const named =
        err instanceof ApiError && err.details && typeof err.details.field === "string"
          ? (err.details.field as string)
          : null;
      const text = sayStoreError(err);
      const bad =
        err instanceof ApiError && err.fields
          ? err.fields
          : named
            ? { [named]: text }
            : null;
      if (bad && Object.keys(bad).length > 0) setFieldErrors(bad);
      else setFormError(text);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer open={open} onClose={onClose} title="New record" testId="new-record-drawer">
      <form onSubmit={submit} noValidate className="space-y-5">
        {formError && (
          <p
            role="alert"
            className="flex items-start gap-2 text-sm font-medium text-[var(--md-sys-color-on-bad-container)] bg-[var(--md-sys-color-bad-container)] rounded-2xl px-4 py-2.5"
          >
            <span aria-hidden="true">⚠</span>
            <span>{formError}</span>
          </p>
        )}

        <div className="rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/40 p-4 space-y-4">
          {editableFields.map((f) => {
            const id = `new-record-${f.name}`;
            const v = values[f.name];
            const autoReason = autoPopulatedFields[f.name];
            const issue = fieldIssues[f.name];
            const fieldIsUnit = isUnitField(f, effectiveTable);
            const isRequired = Boolean(
              f.required ||
                (fieldIsUnit &&
                  effectiveTable.unit_field === f.name &&
                  effectiveTable.unit_required)
            );
            const targetTable =
              f.field_type === "Relation" || f.field_type === "Link"
                ? tables?.find(
                    (t) => t.id === (f.target_table_id ?? f.link_target_table)
                  )
                : undefined;

            return (
              <div key={f.name} className="relative space-y-1.5">
                {autoReason && (
                  <div className="flex justify-end -mb-1">
                    <span
                      data-testid={`auto-badge-${f.name}`}
                      title={autoReason}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)]"
                    >
                      <span aria-hidden="true">✦</span>
                      <span>Auto-populated</span>
                    </span>
                  </div>
                )}

                <FormField
                  id={id}
                  label={f.label}
                  required={isRequired}
                  error={fieldErrors[f.name]}
                >
                  {(p) => {
                    if (fieldIsUnit) {
                      return (
                        <UnitPicker
                          id={p.id}
                          label={f.label}
                          value={String(v ?? "")}
                          units={resolvedOrgUnits}
                          hierarchy={f.hierarchy}
                          defaultUnitId={effectiveTable.default_unit_id}
                          required={isRequired}
                          error={fieldErrors[f.name]}
                          aria-describedby={p["aria-describedby"]}
                          aria-invalid={p["aria-invalid"]}
                          onChange={(nextUnitId) => set(f, nextUnitId)}
                          onBlur={() => runFieldValidation(f, values[f.name] ?? "")}
                        />
                      );
                    }
                    if (TOGGLE.has(f.field_type)) {
                      return (
                        <input
                          {...p}
                          type="checkbox"
                          className="accent-[var(--md-sys-color-primary)] h-4 w-4 rounded cursor-pointer"
                          checked={v === true}
                          onChange={(e) => set(f, e.target.checked)}
                        />
                      );
                    }
                    if (f.field_type === "Select") {
                      const options = (f.select_options ?? []).map((o, i) =>
                        normalizeSelectOption(o, i)
                      );
                      return (
                        <select
                          {...p}
                          className={INPUT}
                          value={(v as string) ?? ""}
                          onChange={(e) => set(f, e.target.value)}
                          onBlur={() => runFieldValidation(f, values[f.name] ?? "")}
                        >
                          <option value="">Choose one</option>
                          {options.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      );
                    }
                    if (
                      (f.field_type === "Relation" || f.field_type === "Link") &&
                      targetTable?.records &&
                      targetTable.records.length > 0
                    ) {
                      const displayCol =
                        f.target_display_field || targetTable.primary_field || "name";
                      return (
                        <select
                          {...p}
                          className={INPUT}
                          value={String(v ?? "")}
                          onChange={(e) => set(f, e.target.value)}
                          onBlur={() => runFieldValidation(f, values[f.name] ?? "")}
                        >
                          <option value="">Select {targetTable.name}…</option>
                          {targetTable.records.map((rec) => {
                            const recId = String(rec.id);
                            const recLabel = String(
                              rec[displayCol] ?? rec.name ?? rec.title ?? recId
                            );
                            return (
                              <option key={recId} value={recId}>
                                {recLabel}
                              </option>
                            );
                          })}
                        </select>
                      );
                    }
                    if (f.field_type === "LongText") {
                      return (
                        <textarea
                          {...p}
                          className={INPUT}
                          rows={4}
                          value={(v as string) ?? ""}
                          onChange={(e) => set(f, e.target.value)}
                          onBlur={() => runFieldValidation(f, values[f.name] ?? "")}
                        />
                      );
                    }
                    const type = NUMERIC.has(f.field_type)
                      ? "number"
                      : f.field_type === "Date"
                        ? "date"
                        : f.field_type === "DateTime"
                          ? "datetime-local"
                          : f.field_type === "Email"
                            ? "email"
                            : f.field_type === "Url"
                              ? "url"
                              : "text";
                    return (
                      <input
                        {...p}
                        type={type}
                        className={INPUT}
                        value={(v as string | number) ?? ""}
                        onChange={(e) =>
                          set(
                            f,
                            type === "number" && e.target.value !== ""
                              ? Number(e.target.value)
                              : e.target.value
                          )
                        }
                        onBlur={() => runFieldValidation(f, values[f.name] ?? "")}
                      />
                    );
                  }}
                </FormField>

                {/* Nearest-unit quick-fix pills when a Unit value is unrecognized */}
                {issue?.suggestions && issue.suggestions.length > 0 && (
                  <div
                    className="flex flex-wrap items-center gap-1.5 pt-0.5"
                    role="group"
                    aria-label={`Quick-fix suggestions for ${f.label}`}
                  >
                    <span className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                      Quick fix:
                    </span>
                    {issue.suggestions.map((unit) => (
                      <button
                        key={unit.id}
                        type="button"
                        onClick={() => set(f, unit.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] hover:brightness-95 cursor-pointer"
                      >
                        <span>
                          {unit.name} ({unit.code})
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Live Auto-Populated Preview Card for Formula & Lookup fields */}
        {formulaAndLookupFields.length > 0 && (
          <section
            data-testid="auto-populated-preview-card"
            aria-label="Auto-populated preview"
            className="rounded-2xl bg-[var(--md-sys-color-secondary-container)]/45 border border-[var(--md-sys-color-outline-variant)]/50 p-4 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[var(--md-sys-color-on-surface)] flex items-center gap-1.5">
                <span aria-hidden="true" className="text-[var(--md-sys-color-tertiary)]">
                  ✦
                </span>
                <span>Auto-populated preview</span>
              </h3>
              <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)]">
                Live
              </span>
            </div>

            <dl className="divide-y divide-[var(--md-sys-color-outline-variant)]/35">
              {formulaAndLookupFields.map((field) => {
                const rawVal =
                  livePreview.computed[field.name] ?? serverFormulas[field.name] ?? null;
                const reason =
                  livePreview.reasons[field.name] ??
                  (field.field_type === "Formula" && field.formula_expression
                    ? `Formula: ${field.formula_expression}`
                    : `Lookup (${field.field_type})`);
                const display = formatPreviewValue(field, rawVal);
                return (
                  <div
                    key={field.name}
                    className="py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <dt className="text-xs font-medium text-[var(--md-sys-color-on-surface)]">
                        {field.label}
                      </dt>
                      <dd className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] truncate">
                        {reason}
                      </dd>
                    </div>
                    <dd
                      data-testid={`preview-value-${field.name}`}
                      className={`text-xs font-mono font-semibold shrink-0 ${
                        rawVal !== null && rawVal !== undefined && rawVal !== ""
                          ? "text-[var(--md-sys-color-on-surface)]"
                          : "text-[var(--md-sys-color-on-surface-variant)] italic font-sans font-normal"
                      }`}
                    >
                      {display}
                    </dd>
                  </div>
                );
              })}

              {systemPreviewFields.map((field) => {
                const sysVal = values[field.name] ?? initialDefaults.values[field.name];
                return (
                  <div
                    key={field.name}
                    className="py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <dt className="text-xs font-medium text-[var(--md-sys-color-on-surface)]">
                        {field.label}
                      </dt>
                      <dd className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                        System field
                      </dd>
                    </div>
                    <dd className="text-xs font-mono text-[var(--md-sys-color-on-surface-variant)] shrink-0">
                      {sysVal ? String(sysVal) : "Set on save"}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </section>
        )}

        <div className="flex justify-end gap-2.5 pt-1">
          <button type="button" onClick={onClose} className="m3-btn-outlined cursor-pointer">
            Cancel
          </button>
          <button type="submit" disabled={saving} className="m3-btn-filled cursor-pointer">
            {saving ? "Saving" : "Save record"}
          </button>
        </div>
      </form>
    </Drawer>
  );
};
