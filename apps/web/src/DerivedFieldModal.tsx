import React, { useEffect, useMemo, useRef, useState } from "react";
import { getAuthToken, getBaseUrl } from "./api";
import { fieldNameFor } from "./AddFieldDrawer";
import type { AppTable, FieldSpec, FieldType } from "./types";
import { Banner, Drawer, FormField, explainError } from "./ui";

export type DerivedFieldKind = "Lookup" | "Rollup" | "Count" | "Formula";
export type RollupFunction = NonNullable<FieldSpec["rollup_function"]>;

export interface DerivedFieldModalProps {
  open: boolean;
  onClose: () => void;
  /** Table where the derived field will live. */
  activeTable: AppTable;
  /** All tables in this app so Link targets can be inspected. */
  tables: AppTable[];
  /** App slug passed to POST /api/v1/formula/preview. */
  appSlug: string;
  /** Starting kind when creating a new derived field. */
  initialKind?: DerivedFieldKind;
  /** Existing derived field when editing. */
  initialField?: FieldSpec | null;
  /** Optional explicit Link fields list; defaults to Link (and legacy Relation) fields on activeTable. */
  linkFields?: FieldSpec[];
  /** Optional sample record sent to POST /api/v1/formula/preview. */
  sampleRecord?: Record<string, unknown>;
  onSave: (field: FieldSpec) => void;
  /** Optional shortcut to create a Link field when the table has none. */
  onCreateLinkField?: () => void;
}

interface FormulaPreviewProblem {
  message: string;
  position: number;
}

interface FormulaPreviewResult {
  valid: boolean;
  result: unknown;
  problems: FormulaPreviewProblem[];
  error?: string | null;
  error_pos?: number | null;
}

const DERIVED_KINDS: { value: DerivedFieldKind; label: string; glyph: string; hint: string }[] = [
  { value: "Lookup", label: "Lookup", glyph: "⌕", hint: "Show a field from linked records" },
  { value: "Rollup", label: "Rollup", glyph: "Σ", hint: "Summarize values across linked records" },
  { value: "Count", label: "Count", glyph: "∑", hint: "Count how many records are linked" },
  { value: "Formula", label: "Formula", glyph: "ƒx", hint: "Compute from fields in the same row" },
];

const ROLLUP_OPTIONS: { value: RollupFunction; label: string; needsNumeric: boolean }[] = [
  { value: "sum", label: "Sum (sum)", needsNumeric: true },
  { value: "avg", label: "Average (avg)", needsNumeric: true },
  { value: "min", label: "Minimum (min)", needsNumeric: true },
  { value: "max", label: "Maximum (max)", needsNumeric: true },
  { value: "count", label: "Count values (count)", needsNumeric: false },
  { value: "concat", label: "Join text (concat)", needsNumeric: false },
];

const NUMERIC_FIELD_TYPES: ReadonlySet<FieldType> = new Set<FieldType>([
  "Number",
  "Currency",
  "Percent",
  "Rating",
  "Autonumber",
  "Count",
  "Rollup",
  "Duration",
]);

const INPUT_CLASS =
  "w-full px-3 py-2 rounded-xl border border-[var(--md-sys-color-outline)] bg-[var(--md-sys-color-surface-container-lowest)] text-sm text-[var(--md-sys-color-on-surface)] placeholder:text-[var(--md-sys-color-on-surface-variant)]/70 focus:outline-none focus:border-[var(--md-sys-color-primary)]";

function formatPreviewValue(val: unknown): string {
  if (val === null || val === undefined) return "null";
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
}

function isDerivedKind(t: FieldType | undefined): t is DerivedFieldKind {
  return t === "Lookup" || t === "Rollup" || t === "Count" || t === "Formula";
}

export const DerivedFieldModal: React.FC<DerivedFieldModalProps> = ({
  open,
  onClose,
  activeTable,
  tables,
  appSlug,
  initialKind = "Lookup",
  initialField,
  linkFields,
  sampleRecord,
  onSave,
  onCreateLinkField,
}) => {
  const availableLinks = useMemo(() => {
    const source = linkFields ?? activeTable.fields;
    return source.filter((f) => f.field_type === "Link" || f.field_type === "Relation");
  }, [linkFields, activeTable.fields]);

  const [kind, setKind] = useState<DerivedFieldKind>(
    isDerivedKind(initialField?.field_type) ? initialField.field_type : initialKind
  );
  const [label, setLabel] = useState("");
  const [selectedLinkName, setSelectedLinkName] = useState("");
  const [targetFieldName, setTargetFieldName] = useState("");
  const [rollupFunction, setRollupFunction] = useState<RollupFunction>("sum");
  const [formulaExpression, setFormulaExpression] = useState("");
  const [ferpaSensitive, setFerpaSensitive] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewResponse, setPreviewResponse] = useState<FormulaPreviewResult | null>(null);
  const [previewRequestError, setPreviewRequestError] = useState<string | null>(null);
  const formulaRef = useRef<HTMLTextAreaElement | null>(null);

  const resolveTargetTable = (linkField?: FieldSpec): AppTable | undefined => {
    if (!linkField) return undefined;
    const tid = linkField.link_target_table || linkField.target_table_id;
    return tid ? tables.find((t) => t.id === tid) : undefined;
  };

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setPreviewResponse(null);
    setPreviewRequestError(null);
    setPreviewLoading(false);

    const nextKind: DerivedFieldKind = isDerivedKind(initialField?.field_type)
      ? initialField.field_type
      : initialKind;
    setKind(nextKind);

    if (initialField) {
      setLabel(initialField.label || "");
      setFerpaSensitive(Boolean(initialField.ferpa_sensitive));
      const via = initialField.computed_via || initialField.linked_field || availableLinks[0]?.name || "";
      setSelectedLinkName(via);
      const viaObj = availableLinks.find((f) => f.name === via);
      const tgtTable = resolveTargetTable(viaObj);
      setTargetFieldName(
        initialField.target_display_field || tgtTable?.primary_field || tgtTable?.fields[0]?.name || ""
      );
      setRollupFunction(initialField.rollup_function || "sum");
      setFormulaExpression(initialField.formula_expression || "");
    } else {
      setLabel("");
      setFerpaSensitive(false);
      const preferredLinks =
        nextKind === "Rollup" || nextKind === "Count"
          ? availableLinks.filter((l) => !l.link_target_app)
          : availableLinks;
      const firstLink = preferredLinks[0] || availableLinks[0];
      setSelectedLinkName(firstLink?.name || "");
      const tgtTable = resolveTargetTable(firstLink);
      setTargetFieldName(tgtTable?.primary_field || tgtTable?.fields[0]?.name || "");
      setRollupFunction("sum");
      setFormulaExpression("");
    }
  }, [open, initialField, initialKind, activeTable.id]);

  const selectedLink = useMemo(
    () => availableLinks.find((f) => f.name === selectedLinkName) || availableLinks[0],
    [availableLinks, selectedLinkName]
  );

  const targetTable = useMemo(
    () => resolveTargetTable(selectedLink),
    [selectedLink, tables]
  );

  const isDatasetLink = Boolean(selectedLink?.link_target_app);
  const datasetBlockedForKind = isDatasetLink && (kind === "Rollup" || kind === "Count");

  const tokenFields = useMemo(
    () => activeTable.fields.filter((f) => f.name !== initialField?.name),
    [activeTable.fields, initialField?.name]
  );

  const selectedTargetFieldObj = useMemo(
    () => targetTable?.fields.find((f) => f.name === targetFieldName),
    [targetTable, targetFieldName]
  );

  const selectedRollupMeta = useMemo(
    () => ROLLUP_OPTIONS.find((r) => r.value === rollupFunction) ?? ROLLUP_OPTIONS[0],
    [rollupFunction]
  );

  const rollupTypeMismatch =
    kind === "Rollup" &&
    selectedRollupMeta.needsNumeric &&
    selectedTargetFieldObj !== undefined &&
    !NUMERIC_FIELD_TYPES.has(selectedTargetFieldObj.field_type);

  const handleLinkChange = (nextLinkName: string) => {
    setSelectedLinkName(nextLinkName);
    setFormError(null);
    const linkObj = availableLinks.find((f) => f.name === nextLinkName);
    const nextTargetTable = resolveTargetTable(linkObj);
    if (nextTargetTable) {
      if (kind === "Rollup") {
        const numericField = nextTargetTable.fields.find((f) => NUMERIC_FIELD_TYPES.has(f.field_type));
        setTargetFieldName(numericField?.name || nextTargetTable.fields[0]?.name || "");
      } else {
        setTargetFieldName(nextTargetTable.primary_field || nextTargetTable.fields[0]?.name || "");
      }
    } else {
      setTargetFieldName("");
    }
  };

  const insertColumnToken = (fieldName: string) => {
    const token = `{${fieldName}}`;
    const el = formulaRef.current;
    if (el && typeof el.selectionStart === "number" && typeof el.selectionEnd === "number") {
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = `${formulaExpression.slice(0, start)}${token}${formulaExpression.slice(end)}`;
      setFormulaExpression(next);
      setPreviewResponse(null);
      setPreviewRequestError(null);
      const nextCursor = start + token.length;
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      });
    } else {
      setFormulaExpression((prev) => `${prev}${prev && !prev.endsWith(" ") ? " " : ""}${token}`);
      setPreviewResponse(null);
      setPreviewRequestError(null);
    }
  };

  const handleTestFormula = async () => {
    const expr = formulaExpression.trim();
    if (!expr) {
      setPreviewRequestError("Enter a formula expression before testing.");
      setPreviewResponse(null);
      return;
    }

    setPreviewLoading(true);
    setPreviewRequestError(null);
    setPreviewResponse(null);

    try {
      const token = getAuthToken();
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (token) {
        headers["Authorization"] = `Bearer ${token}`;
      }

      const payload: Record<string, unknown> = {
        expression: expr,
        table_id: activeTable.id,
        app_slug: appSlug,
      };
      const record = sampleRecord ?? activeTable.records?.[0];
      if (record) {
        payload.record = record;
      }

      const res = await fetch(`${getBaseUrl()}/formula/preview`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        let message = `Formula preview failed (HTTP ${res.status})`;
        try {
          const body = await res.json();
          if (body?.message || body?.error) {
            message = body.message || body.error;
          }
        } catch (parseErr) {
          message = `${message}: ${explainError(parseErr).message}`;
        }
        setPreviewRequestError(message);
        return;
      }

      const data = (await res.json()) as FormulaPreviewResult;
      setPreviewResponse(data);
    } catch (err) {
      setPreviewRequestError(explainError(err).message);
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setFormError("Give the field a label.");
      return;
    }

    const existingNames = activeTable.fields
      .filter((f) => f.name !== initialField?.name)
      .map((f) => f.name);
    const fieldName = initialField?.name || fieldNameFor(trimmedLabel, existingNames);

    if (kind === "Formula") {
      const expr = formulaExpression.trim();
      if (!expr) {
        setFormError("Write a formula expression, such as {budget} - {spent}.");
        return;
      }
      onSave({
        name: fieldName,
        label: trimmedLabel,
        field_type: "Formula",
        required: false,
        ferpa_sensitive: ferpaSensitive,
        formula_expression: expr,
      });
      onClose();
      return;
    }

    if (!selectedLink) {
      setFormError("This table needs at least one Link field first.");
      return;
    }

    if (datasetBlockedForKind) {
      setFormError("Rollup and Count work only on links to tables in this app. Choose a same-app Link field.");
      return;
    }

    const targetTableId = selectedLink.link_target_table || selectedLink.target_table_id;

    if (kind === "Count") {
      onSave({
        name: fieldName,
        label: trimmedLabel,
        field_type: "Count",
        required: false,
        ferpa_sensitive: ferpaSensitive,
        computed_via: selectedLink.name,
        linked_field: selectedLink.name,
        target_table_id: targetTableId,
      });
      onClose();
      return;
    }

    const trimmedTargetField = targetFieldName.trim();
    if (!trimmedTargetField) {
      setFormError("Choose a field on the linked table.");
      return;
    }

    if (kind === "Lookup") {
      onSave({
        name: fieldName,
        label: trimmedLabel,
        field_type: "Lookup",
        required: false,
        ferpa_sensitive: ferpaSensitive,
        computed_via: selectedLink.name,
        linked_field: selectedLink.name,
        target_table_id: targetTableId,
        target_display_field: trimmedTargetField,
      });
      onClose();
      return;
    }

    if (rollupTypeMismatch) {
      setFormError(
        `${selectedRollupMeta.label} requires a numeric field on ${targetTable?.name || "the target table"}.`
      );
      return;
    }

    onSave({
      name: fieldName,
      label: trimmedLabel,
      field_type: "Rollup",
      required: false,
      ferpa_sensitive: ferpaSensitive,
      computed_via: selectedLink.name,
      linked_field: selectedLink.name,
      target_table_id: targetTableId,
      target_display_field: trimmedTargetField,
      rollup_function: rollupFunction,
    });
    onClose();
  };

  const summarySentence = useMemo(() => {
    if (kind === "Formula") {
      return formulaExpression.trim()
        ? `Computes "${formulaExpression.trim()}" for each row in ${activeTable.name}.`
        : `Computes a value from fields in each ${activeTable.name} row.`;
    }
    if (!selectedLink) {
      return `Add a Link field on ${activeTable.name} to configure this ${kind.toLowerCase()} field.`;
    }
    const targetName = targetTable?.name || selectedLink.link_target_table || "the linked table";
    if (kind === "Count") {
      return `Counts linked ${targetName} rows through ${selectedLink.label}.`;
    }
    if (kind === "Lookup") {
      return `Pulls ${targetFieldName || "a field"} from linked ${targetName} rows through ${selectedLink.label}.`;
    }
    return `Calculates ${rollupFunction} of ${targetFieldName || "a field"} across linked ${targetName} rows through ${selectedLink.label}.`;
  }, [kind, formulaExpression, activeTable.name, selectedLink, targetTable, targetFieldName, rollupFunction]);

  const errorPos = previewResponse?.error_pos ?? previewResponse?.problems?.[0]?.position ?? null;
  const errorMsg = previewResponse?.error ?? previewResponse?.problems?.[0]?.message ?? null;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={initialField ? `Edit ${kind} Field` : `Add ${kind} Field`}
      variant="modal"
      size="lg"
      testId="derived-field-modal"
      closeTestId="close-derived-modal-btn"
    >
      <form onSubmit={handleSave} className="space-y-5 text-[var(--md-sys-color-on-surface)]">
        {/* Kind Selector */}
        {!initialField && (
          <div className="space-y-1.5">
            <span className="block text-xs font-semibold text-[var(--md-sys-color-on-surface)]">
              Derived field type
            </span>
            <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Derived field type">
              {DERIVED_KINDS.map((item) => {
                const active = kind === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    data-testid={`derived-kind-${item.value}`}
                    aria-pressed={active}
                    onClick={() => {
                      const nextKind = item.value;
                      setKind(nextKind);
                      setFormError(null);
                      setPreviewResponse(null);
                      setPreviewRequestError(null);
                      if (nextKind === "Rollup" || nextKind === "Count") {
                        const chosen =
                          selectedLink && !selectedLink.link_target_app
                            ? selectedLink
                            : availableLinks.find((l) => !l.link_target_app) || selectedLink;
                        if (chosen) {
                          setSelectedLinkName(chosen.name);
                          const tgt = resolveTargetTable(chosen);
                          if (nextKind === "Rollup" && tgt) {
                            const numField = tgt.fields.find((f) => NUMERIC_FIELD_TYPES.has(f.field_type));
                            setTargetFieldName(numField?.name || tgt.fields[0]?.name || "");
                          }
                        }
                      }
                    }}
                    className={`px-2.5 py-2 rounded-xl border text-left transition-colors cursor-pointer ${
                      active
                        ? "border-[var(--md-sys-color-primary)] bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)]"
                        : "border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface)] hover:border-[var(--md-sys-color-primary)]/60"
                    }`}
                  >
                    <span className="flex items-center gap-1.5 text-xs font-semibold">
                      <span aria-hidden="true">{item.glyph}</span>
                      <span>{item.label}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {formError && <Banner kind="error">{formError}</Banner>}

        {/* Label */}
        <FormField id="derived-field-label" label="Field label" required>
          {(p) => (
            <input
              {...p}
              type="text"
              data-testid="derived-field-label-input"
              placeholder={
                kind === "Lookup"
                  ? "e.g. Faculty Email"
                  : kind === "Rollup"
                  ? "e.g. Total Allocated"
                  : kind === "Count"
                  ? "e.g. Allocation Count"
                  : "e.g. Remaining Budget"
              }
              className={INPUT_CLASS}
              value={label}
              onChange={(e) => {
                setLabel(e.target.value);
                setFormError(null);
              }}
            />
          )}
        </FormField>

        {/* Link-backed kinds: Lookup, Rollup, Count */}
        {kind !== "Formula" && (
          <div className="space-y-4">
            {availableLinks.length === 0 ? (
              <Banner kind="warning">
                <div className="space-y-2">
                  <p>
                    {activeTable.name} has no Link fields yet. Add a Link field first so {kind} has linked records to read.
                  </p>
                  {onCreateLinkField && (
                    <button
                      type="button"
                      data-testid="derived-create-link-btn"
                      onClick={() => {
                        onClose();
                        onCreateLinkField();
                      }}
                      className="m3-btn-tonal text-xs cursor-pointer"
                    >
                      Create a Link field
                    </button>
                  )}
                </div>
              </Banner>
            ) : (
              <>
                <FormField
                  id="derived-link-field"
                  label="Link field"
                  hint="Choose which Link column on this table to follow."
                  required
                >
                  {(p) => (
                    <select
                      {...p}
                      data-testid="derived-link-field-select"
                      className={`${INPUT_CLASS} cursor-pointer`}
                      value={selectedLink?.name || ""}
                      onChange={(e) => handleLinkChange(e.target.value)}
                    >
                      {availableLinks.map((lf) => (
                        <option key={lf.name} value={lf.name}>
                          {lf.label} ({lf.link_target_app ? `dataset: ${lf.link_target_app}` : lf.link_target_table || lf.target_table_id || "linked"})
                        </option>
                      ))}
                    </select>
                  )}
                </FormField>

                {datasetBlockedForKind && (
                  <Banner kind="warning">
                    Only Lookup can read a synced dataset link right now. Choose a Link field that points to a table in this app.
                  </Banner>
                )}

                {(kind === "Lookup" || kind === "Rollup") && (
                  <FormField
                    id="derived-target-field"
                    label={`Field on ${targetTable?.name || selectedLink?.link_target_table || "linked table"}`}
                    hint={
                      kind === "Rollup" && selectedRollupMeta.needsNumeric
                        ? "Sum, average, min, and max require a numeric field."
                        : "Select the field whose values will be pulled across the link."
                    }
                    required
                  >
                    {(p) =>
                      targetTable && targetTable.fields.length > 0 ? (
                        <select
                          {...p}
                          data-testid="derived-target-field-select"
                          className={`${INPUT_CLASS} cursor-pointer`}
                          value={targetFieldName}
                          onChange={(e) => {
                            setTargetFieldName(e.target.value);
                            setFormError(null);
                          }}
                        >
                          {targetTable.fields.map((tf) => (
                            <option key={tf.name} value={tf.name}>
                              {tf.label} ({tf.field_type})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          {...p}
                          type="text"
                          data-testid="derived-target-field-input"
                          placeholder="e.g. title or code"
                          className={INPUT_CLASS}
                          value={targetFieldName}
                          onChange={(e) => {
                            setTargetFieldName(e.target.value);
                            setFormError(null);
                          }}
                        />
                      )
                    }
                  </FormField>
                )}

                {kind === "Rollup" && (
                  <FormField
                    id="derived-rollup-function"
                    label="Aggregation function"
                    hint="How linked values are combined into one result."
                    required
                  >
                    {(p) => (
                      <select
                        {...p}
                        data-testid="derived-rollup-function-select"
                        className={`${INPUT_CLASS} cursor-pointer`}
                        value={rollupFunction}
                        onChange={(e) => {
                          setRollupFunction(e.target.value as RollupFunction);
                          setFormError(null);
                        }}
                      >
                        {ROLLUP_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </FormField>
                )}

                {rollupTypeMismatch && (
                  <Banner kind="warning">
                    {selectedTargetFieldObj?.label} is a {selectedTargetFieldObj?.field_type} field. Pick a numeric field or switch to count.
                  </Banner>
                )}
              </>
            )}
          </div>
        )}

        {/* Formula Builder */}
        {kind === "Formula" && (
          <div className="space-y-3.5">
            <FormField
              id="derived-formula-expression"
              label="Formula expression"
              hint="Click any field chip below to insert its token, or type an expression such as {budget} - {spent}."
              required
            >
              {(p) => (
                <textarea
                  {...p}
                  ref={formulaRef}
                  rows={3}
                  data-testid="derived-formula-input"
                  placeholder="{budget} - {spent}"
                  className={`${INPUT_CLASS} font-mono`}
                  value={formulaExpression}
                  onChange={(e) => {
                    setFormulaExpression(e.target.value);
                    setPreviewResponse(null);
                    setPreviewRequestError(null);
                    setFormError(null);
                  }}
                />
              )}
            </FormField>

            {/* Clickable Column-Token Chips */}
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-[var(--md-sys-color-on-surface-variant)]">
                Insert column token from {activeTable.name}
              </span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Table column tokens">
                {tokenFields.map((tf) => (
                  <button
                    key={tf.name}
                    type="button"
                    data-testid={`formula-token-${tf.name}`}
                    onClick={() => insertColumnToken(tf.name)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] hover:border-[var(--md-sys-color-primary)] cursor-pointer transition-colors"
                  >
                    <span className="font-medium">{tf.label}</span>
                    <code className="font-mono text-[11px] opacity-80">{"{" + tf.name + "}"}</code>
                  </button>
                ))}
              </div>
            </div>

            {/* Test Formula Bar */}
            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                data-testid="test-formula-btn"
                onClick={() => void handleTestFormula()}
                disabled={previewLoading || !formulaExpression.trim()}
                className="m3-btn-tonal text-xs cursor-pointer"
              >
                {previewLoading ? "Testing formula…" : "Test formula"}
              </button>
              <span className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                Evaluates on the server via <code className="font-mono">/formula/preview</code>
              </span>
            </div>

            {previewRequestError && <Banner kind="error">{previewRequestError}</Banner>}

            {previewResponse && previewResponse.valid && (
              <div
                data-testid="derived-formula-preview-valid"
                role="status"
                aria-live="polite"
                className="rounded-2xl border border-[var(--md-sys-color-ok)]/30 bg-[var(--md-sys-color-ok-container)] px-4 py-3 text-xs text-[var(--md-sys-color-on-ok-container)]"
              >
                <span className="block font-semibold uppercase tracking-wider text-[11px] opacity-80 mb-0.5">
                  Valid formula preview
                </span>
                <p className="font-mono text-sm font-semibold">
                  Result: {formatPreviewValue(previewResponse.result)}
                </p>
              </div>
            )}

            {previewResponse && !previewResponse.valid && (
              <div
                data-testid="derived-formula-preview-error"
                role="alert"
                className="rounded-2xl border border-[var(--md-sys-color-bad)]/35 bg-[var(--md-sys-color-bad-container)] px-4 py-3 text-xs text-[var(--md-sys-color-on-bad-container)] space-y-1.5"
              >
                <div className="font-semibold">
                  {errorMsg || "Formula syntax error"}
                  {errorPos !== null ? ` (position ${errorPos})` : ""}
                </div>
                {errorPos !== null && (
                  <pre className="font-mono text-xs overflow-x-auto bg-[var(--md-sys-color-surface-container-lowest)]/70 text-[var(--md-sys-color-on-surface)] rounded-lg px-2.5 py-2">
                    <div>{formulaExpression}</div>
                    <div
                      data-testid="derived-formula-error-caret"
                      className="text-[var(--md-sys-color-bad)] font-bold"
                    >
                      {" ".repeat(Math.max(0, Math.min(errorPos, formulaExpression.length)))}^
                    </div>
                  </pre>
                )}
              </div>
            )}
          </div>
        )}

        {/* Sensitive toggle */}
        <label className="flex items-start gap-2.5 text-xs text-[var(--md-sys-color-on-surface)] rounded-2xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] p-3 cursor-pointer">
          <input
            type="checkbox"
            data-testid="derived-field-sensitive-checkbox"
            checked={ferpaSensitive}
            onChange={(e) => setFerpaSensitive(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded accent-[var(--md-sys-color-primary)]"
          />
          <span>Sensitive (FERPA/PHI): restrict access and mask for unauthorized readers</span>
        </label>

        {/* Plain-English Summary */}
        <div
          data-testid="derived-field-summary"
          role="status"
          aria-live="polite"
          className="rounded-2xl border border-[var(--md-sys-color-primary)]/25 bg-[var(--md-sys-color-primary-container)]/50 px-4 py-3 text-xs text-[var(--md-sys-color-on-primary-container)]"
        >
          <span className="block text-[11px] font-semibold uppercase tracking-wider opacity-80 mb-0.5">
            Field summary
          </span>
          <p className="font-medium leading-relaxed">{summarySentence}</p>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[var(--md-sys-color-outline-variant)]/70">
          <button
            type="button"
            data-testid="cancel-derived-field-btn"
            onClick={onClose}
            className="m3-btn-outlined text-xs cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            data-testid="save-derived-field-btn"
            disabled={(kind !== "Formula" && availableLinks.length === 0) || datasetBlockedForKind}
            className="m3-btn-filled text-xs cursor-pointer"
          >
            {initialField ? `Update ${kind} Field` : `Create ${kind} Field`}
          </button>
        </div>
      </form>
    </Drawer>
  );
};
