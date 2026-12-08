import React, { useMemo, useState } from "react";
import { Drawer } from "./ui/Drawer";
import { FormField } from "./ui/FormField";
import { Banner } from "./ui/Banner";
import type { AppTable, FieldSpec, FieldType, SelectOption, SelectOptionColor } from "./types";

export type DerivedFieldKind = "Lookup" | "Rollup" | "Count" | "Formula";

export interface FieldTypeChoice {
  value: FieldType;
  label: string;
  glyph: string;
  hint: string;
}

export interface FieldCategory {
  id: string;
  title: string;
  items: FieldTypeChoice[];
}

/** Ordered tonal categories for the field creator. */
export const FIELD_CATEGORIES: FieldCategory[] = [
  {
    id: "text_numbers",
    title: "Text & Numbers",
    items: [
      { value: "Text", label: "Text", glyph: "Aa", hint: "Single-line text value" },
      { value: "LongText", label: "Long text", glyph: "¶", hint: "Multi-line notes or paragraphs" },
      { value: "Number", label: "Number", glyph: "#", hint: "Integer or decimal amount" },
      { value: "Currency", label: "Currency", glyph: "$", hint: "Monetary amount with symbol" },
      { value: "Percent", label: "Percent", glyph: "%", hint: "Percentage value" },
      { value: "Rating", label: "Rating", glyph: "★", hint: "1 to 5 star scale" },
    ],
  },
  {
    id: "choice_people_dates",
    title: "Choice, People & Dates",
    items: [
      { value: "Select", label: "Choice from a list", glyph: "▾", hint: "Pick one option" },
      { value: "MultiSelect", label: "Multi-select", glyph: "☰", hint: "Pick multiple tags" },
      { value: "Checkbox", label: "Checkbox", glyph: "☑", hint: "Yes or no toggle" },
      { value: "Date", label: "Date", glyph: "📅", hint: "Calendar date" },
      { value: "DateTime", label: "Date and time", glyph: "⏱", hint: "Timestamp with clock time" },
      { value: "Duration", label: "Duration", glyph: "⌛", hint: "Elapsed time length" },
      { value: "Email", label: "Email", glyph: "@", hint: "Email address" },
      { value: "Url", label: "Web address", glyph: "↗", hint: "Link to a web page" },
      { value: "Phone", label: "Phone", glyph: "☎", hint: "Telephone number" },
      { value: "Collaborator", label: "Collaborator", glyph: "◉", hint: "Person in the institution" },
      { value: "Unit", label: "Org unit", glyph: "❖", hint: "Governed organization unit" },
      { value: "Attachment", label: "Attachment", glyph: "📎", hint: "Uploaded file or document" },
    ],
  },
  {
    id: "relationships_rollups",
    title: "Relationships & Rollups",
    items: [
      { value: "Link", label: "Link", glyph: "⛓", hint: "Link records to another table or synced dataset" },
      { value: "Lookup", label: "Lookup", glyph: "⌕", hint: "Pull a field across a Link field" },
      { value: "Rollup", label: "Rollup", glyph: "Σ", hint: "Aggregate linked values: sum, avg, min, max, count, concat" },
      { value: "Count", label: "Count", glyph: "∑", hint: "Count linked records" },
    ],
  },
  {
    id: "computed",
    title: "Computed",
    items: [
      { value: "Formula", label: "Formula", glyph: "ƒx", hint: "Calculate from fields in the same row" },
    ],
  },
];

/** The plain field types a person can add. Kept exported for existing callers. */
export const PLAIN_FIELD_TYPES: { value: FieldType; label: string }[] = FIELD_CATEGORIES
  .filter((cat) => cat.id === "text_numbers" || cat.id === "choice_people_dates")
  .flatMap((cat) => cat.items.map((item) => ({ value: item.value, label: item.label })));

const SELECT_COLOR_PALETTE: SelectOptionColor[] = [
  "info",
  "ok",
  "warn",
  "accent1",
  "accent2",
  "accent3",
  "bad",
  "neutral",
];

const DERIVED_TYPES: ReadonlySet<FieldType> = new Set<FieldType>(["Lookup", "Rollup", "Count", "Formula"]);
const NUMERIC_TYPES: ReadonlySet<FieldType> = new Set<FieldType>(["Number", "Currency", "Percent", "Rating"]);
const NO_DEFAULT_TYPES: ReadonlySet<FieldType> = new Set<FieldType>([
  "Link",
  "Lookup",
  "Rollup",
  "Count",
  "Formula",
  "Attachment",
  "Collaborator",
  "Unit",
]);

const ROLLUP_FUNCTIONS: { value: NonNullable<FieldSpec["rollup_function"]>; label: string }[] = [
  { value: "sum", label: "Sum (sum)" },
  { value: "avg", label: "Average (avg)" },
  { value: "min", label: "Minimum (min)" },
  { value: "max", label: "Maximum (max)" },
  { value: "count", label: "Count values (count)" },
  { value: "concat", label: "Join text (concat)" },
];

/** A valid manifest field name from its label: ^[a-z][a-z0-9_]{0,62}$ and unique among taken names. */
export function fieldNameFor(label: string, taken: string[]): string {
  let base = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!base) base = "field";
  if (/^[0-9]/.test(base)) base = `f_${base}`;
  base = base.slice(0, 63);
  let name = base;
  for (let n = 2; taken.includes(name); n++) {
    const suffix = `_${n}`;
    name = `${base.slice(0, 63 - suffix.length)}${suffix}`;
  }
  return name;
}

/** Splits comma-separated choices into deduplicated SelectOption items with M3 semantic colors. */
export function parseSelectChoices(raw: string): SelectOption[] {
  const seen = new Set<string>();
  const out: SelectOption[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push({
      id: trimmed,
      label: trimmed,
      color: SELECT_COLOR_PALETTE[out.length % SELECT_COLOR_PALETTE.length],
      order: out.length,
    });
  }
  return out;
}

export interface AddFieldDrawerProps {
  open: boolean;
  onClose: () => void;
  /** The names of the fields the table has. */
  existingNames: string[];
  onAdd: (field: FieldSpec) => void;
  /** Opens the linked field form instead (existing caller prop). */
  onAddLinked?: () => void;
  /** Opens the linked field form when Link is picked. */
  onPickLink?: () => void;
  /** Opens DerivedFieldModal when Lookup, Rollup, Count, or Formula is picked. */
  onPickDerived?: (kind: DerivedFieldKind) => void;
  /** Indicates whether this table already has at least one Link field. */
  hasLinkFields?: boolean;
  /** Link fields on this table for inline Lookup/Rollup/Count setup when onPickDerived is omitted. */
  availableLinkFields?: FieldSpec[];
  /** Tables in this app so inline Lookup/Rollup setup can pick a target field. */
  tables?: AppTable[];
  /** Fields on the active table for clickable inline Formula tokens. */
  tableFields?: FieldSpec[];
}

const INPUT_CLASS =
  "w-full px-3 py-2 rounded-xl border border-[var(--md-sys-color-outline)] bg-[var(--md-sys-color-surface-container-lowest)] text-sm text-[var(--md-sys-color-on-surface)] placeholder:text-[var(--md-sys-color-on-surface-variant)]/70 focus:outline-none focus:border-[var(--md-sys-color-primary)]";

/** Categorized M3 drawer for creating plain, choice, relational, and computed fields. */
export const AddFieldDrawer: React.FC<AddFieldDrawerProps> = ({
  open,
  onClose,
  existingNames,
  onAdd,
  onAddLinked,
  onPickLink,
  onPickDerived,
  hasLinkFields,
  availableLinkFields,
  tables = [],
  tableFields = [],
}) => {
  const [label, setLabel] = useState("");
  const [type, setType] = useState<FieldType>("Text");
  const [required, setRequired] = useState(false);
  const [ferpaSensitive, setFerpaSensitive] = useState(false);
  const [choices, setChoices] = useState("");
  const [currencySymbol, setCurrencySymbol] = useState("$");
  const [unitHierarchy, setUnitHierarchy] = useState("org");
  const [defaultRaw, setDefaultRaw] = useState("");
  const [inlineLinkName, setInlineLinkName] = useState("");
  const [inlineTargetField, setInlineTargetField] = useState("");
  const [inlineRollupFn, setInlineRollupFn] = useState<NonNullable<FieldSpec["rollup_function"]>>("sum");
  const [inlineFormula, setInlineFormula] = useState("");
  const [error, setError] = useState<string | undefined>();

  const openLinkedHandler = onPickLink ?? onAddLinked;
  const linkFieldList = useMemo(
    () => (availableLinkFields ?? []).filter((f) => f.field_type === "Link" || f.field_type === "Relation"),
    [availableLinkFields]
  );
  const effectiveHasLinks =
    hasLinkFields !== undefined
      ? hasLinkFields
      : availableLinkFields !== undefined
      ? linkFieldList.length > 0
      : true;

  const selectedInlineLink = useMemo(
    () => linkFieldList.find((f) => f.name === inlineLinkName) ?? linkFieldList[0],
    [linkFieldList, inlineLinkName]
  );

  const selectedInlineTargetTable = useMemo(() => {
    const targetId = selectedInlineLink?.link_target_table ?? selectedInlineLink?.target_table_id;
    return targetId ? tables.find((t) => t.id === targetId) : undefined;
  }, [selectedInlineLink, tables]);

  const parsedChoices = useMemo(() => parseSelectChoices(choices), [choices]);
  const isDerived = DERIVED_TYPES.has(type);
  const needsChoices = type === "Select" || type === "MultiSelect";

  const resetForm = () => {
    setLabel("");
    setType("Text");
    setRequired(false);
    setFerpaSensitive(false);
    setChoices("");
    setCurrencySymbol("$");
    setUnitHierarchy("org");
    setDefaultRaw("");
    setInlineLinkName("");
    setInlineTargetField("");
    setInlineRollupFn("sum");
    setInlineFormula("");
    setError(undefined);
  };

  const handleSelectType = (nextType: FieldType) => {
    setError(undefined);
    if (nextType === "Link") {
      onClose();
      openLinkedHandler?.();
      return;
    }
    if (DERIVED_TYPES.has(nextType) && onPickDerived) {
      onClose();
      onPickDerived(nextType as DerivedFieldKind);
      return;
    }
    setType(nextType);
    if ((nextType === "Lookup" || nextType === "Rollup" || nextType === "Count") && linkFieldList.length > 0) {
      const firstLink = linkFieldList[0];
      setInlineLinkName(firstLink.name);
      const targetId = firstLink.link_target_table ?? firstLink.target_table_id;
      const targetTable = targetId ? tables.find((t) => t.id === targetId) : undefined;
      setInlineTargetField(targetTable?.primary_field || targetTable?.fields[0]?.name || "");
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setError("Give the field a label.");
      return;
    }

    if (needsChoices && parsedChoices.length === 0) {
      setError("List at least one choice, separated by commas.");
      return;
    }

    if (type === "Unit" && !unitHierarchy.trim()) {
      setError("Enter a hierarchy key for this organization unit field.");
      return;
    }

    let parsedDefault: unknown;
    const trimmedDefault = defaultRaw.trim();
    if (!NO_DEFAULT_TYPES.has(type) && trimmedDefault !== "") {
      if (NUMERIC_TYPES.has(type)) {
        const num = Number(trimmedDefault);
        if (Number.isNaN(num)) {
          setError("Enter a valid number for the default value.");
          return;
        }
        parsedDefault = num;
      } else if (type === "Checkbox") {
        parsedDefault = trimmedDefault.toLowerCase() === "true" || trimmedDefault === "1" || trimmedDefault.toLowerCase() === "yes";
      } else {
        parsedDefault = trimmedDefault;
      }
    }

    const baseField: FieldSpec = {
      name: fieldNameFor(trimmedLabel, existingNames),
      label: trimmedLabel,
      field_type: type,
      required: isDerived ? false : required,
      ferpa_sensitive: ferpaSensitive,
      ...(needsChoices ? { select_options: parsedChoices } : {}),
      ...(type === "Currency" ? { currency_symbol: currencySymbol.trim() || "$" } : {}),
      ...(type === "Unit" ? { hierarchy: unitHierarchy.trim() } : {}),
      ...(parsedDefault !== undefined ? { default: parsedDefault, default_value: parsedDefault } : {}),
    };

    if (type === "Lookup" || type === "Rollup" || type === "Count") {
      if (!selectedInlineLink) {
        setError("Add a Link field first before creating a Lookup, Rollup, or Count.");
        return;
      }
      if ((type === "Rollup" || type === "Count") && selectedInlineLink.link_target_app) {
        setError("Rollup and Count only work on same-app table links. Pick another Link field.");
        return;
      }
      const targetField = inlineTargetField.trim() || selectedInlineTargetTable?.fields[0]?.name || "";
      if ((type === "Lookup" || type === "Rollup") && !targetField) {
        setError("Choose a field on the linked table.");
        return;
      }
      baseField.computed_via = selectedInlineLink.name;
      baseField.linked_field = selectedInlineLink.name;
      baseField.target_table_id = selectedInlineLink.link_target_table ?? selectedInlineLink.target_table_id;
      if (type === "Lookup" || type === "Rollup") {
        baseField.target_display_field = targetField;
      }
      if (type === "Rollup") {
        baseField.rollup_function = inlineRollupFn;
      }
    } else if (type === "Formula") {
      if (!inlineFormula.trim()) {
        setError("Write a formula expression, such as {budget} * 0.2.");
        return;
      }
      baseField.formula_expression = inlineFormula.trim();
    }

    onAdd(baseField);
    resetForm();
    onClose();
  };

  return (
    <Drawer open={open} onClose={onClose} title="Add field" testId="add-field-drawer">
      <form onSubmit={submit} data-testid="add-field-form" className="space-y-5">
        <FormField id="add-field-label" label="Label" error={error} required>
          {(p) => (
            <input
              {...p}
              type="text"
              data-testid="add-field-label-input"
              placeholder="e.g. Award Amount, Review Tags, Home Department"
              className={INPUT_CLASS}
              value={label}
              onChange={(e) => {
                setLabel(e.target.value);
                setError(undefined);
              }}
            />
          )}
        </FormField>

        {/* Accessible quick-jump Type select synced with the categorized M3 cards below */}
        <FormField id="add-field-type" label="Type">
          {(p) => (
            <select
              {...p}
              data-testid="add-field-type-select"
              className={`${INPUT_CLASS} cursor-pointer`}
              value={type}
              onChange={(e) => handleSelectType(e.target.value as FieldType)}
            >
              {FIELD_CATEGORIES.map((category) => (
                <optgroup key={category.id} label={category.title}>
                  {category.items.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          )}
        </FormField>

        {/* Categorized M3 Field Type Picker */}
        <div className="space-y-3.5" role="group" aria-label="Field type categories">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-[var(--md-sys-color-on-surface)]">Field type</span>
            <span className="text-xs text-[var(--md-sys-color-on-surface-variant)]">
              Selected: <strong className="text-[var(--md-sys-color-primary)]">{type}</strong>
            </span>
          </div>

          {FIELD_CATEGORIES.map((category) => (
            <section
              key={category.id}
              aria-label={category.title}
              className="rounded-2xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] p-3 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)]">
                  {category.title}
                </h3>
                {category.id === "relationships_rollups" && !effectiveHasLinks && (
                  <span
                    data-testid="add-field-link-hint"
                    className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[var(--md-sys-color-warn-container)] text-[var(--md-sys-color-on-warn-container)]"
                  >
                    Add a Link field first for Lookup, Rollup, or Count
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {category.items.map((item) => {
                  const selected = type === item.value;
                  return (
                    <button
                      key={item.value}
                      type="button"
                      data-testid={`field-type-option-${item.value}`}
                      aria-pressed={selected}
                      onClick={() => handleSelectType(item.value)}
                      className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                        selected
                          ? "border-[var(--md-sys-color-primary)] bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)]"
                          : "border-[var(--md-sys-color-outline-variant)]/70 bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)] hover:border-[var(--md-sys-color-primary)]/60 hover:bg-[var(--md-sys-color-surface-container)]"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`w-7 h-7 shrink-0 rounded-lg inline-flex items-center justify-center text-xs font-semibold ${
                          selected
                            ? "bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)]"
                            : "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]"
                        }`}
                      >
                        {item.glyph}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs font-semibold leading-tight">{item.label}</span>
                        <span
                          className={`block text-[11px] leading-snug mt-0.5 ${
                            selected
                              ? "text-[var(--md-sys-color-on-primary-container)]/85"
                              : "text-[var(--md-sys-color-on-surface-variant)]"
                          }`}
                        >
                          {item.hint}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>

        {/* Inline Select / MultiSelect Choices */}
        {needsChoices && (
          <div className="space-y-2 rounded-2xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] p-3.5">
            <FormField
              id="add-field-choices"
              label={type === "MultiSelect" ? "Tag choices" : "Choices"}
              hint="Separate choices with commas. Duplicate items are merged."
              required
            >
              {(p) => (
                <input
                  {...p}
                  type="text"
                  data-testid="add-field-choices-input"
                  placeholder="e.g. Draft, Under Review, Approved"
                  className={INPUT_CLASS}
                  value={choices}
                  onChange={(e) => {
                    setChoices(e.target.value);
                    setError(undefined);
                  }}
                />
              )}
            </FormField>
            {parsedChoices.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1" aria-label="Choice preview">
                {parsedChoices.map((opt) => (
                  <span
                    key={opt.id}
                    className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]"
                  >
                    {opt.label}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Inline Currency Symbol */}
        {type === "Currency" && (
          <FormField id="add-field-currency-symbol" label="Currency symbol" hint="Shown before each amount, such as $, EUR, or £.">
            {(p) => (
              <input
                {...p}
                type="text"
                data-testid="add-field-currency-symbol-input"
                className={INPUT_CLASS}
                value={currencySymbol}
                onChange={(e) => setCurrencySymbol(e.target.value)}
              />
            )}
          </FormField>
        )}

        {/* Inline Unit Hierarchy */}
        {type === "Unit" && (
          <FormField
            id="add-field-unit-hierarchy"
            label="Organization hierarchy key"
            hint="Matches a declared unit hierarchy, such as org or academic."
            required
          >
            {(p) => (
              <input
                {...p}
                type="text"
                data-testid="add-field-unit-hierarchy-input"
                className={INPUT_CLASS}
                value={unitHierarchy}
                onChange={(e) => {
                  setUnitHierarchy(e.target.value);
                  setError(undefined);
                }}
              />
            )}
          </FormField>
        )}

        {/* Inline Derived Config when onPickDerived is not provided */}
        {!onPickDerived && (type === "Lookup" || type === "Rollup" || type === "Count") && (
          <div className="space-y-3 rounded-2xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] p-3.5">
            {linkFieldList.length === 0 ? (
              <Banner kind="warning">
                <div className="space-y-2">
                  <p>Add a Link field first so this column has linked records to read.</p>
                  {openLinkedHandler && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        openLinkedHandler();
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
                <FormField id="add-field-inline-link" label="Through Link field" required>
                  {(p) => (
                    <select
                      {...p}
                      data-testid="add-field-inline-link-select"
                      className={INPUT_CLASS}
                      value={selectedInlineLink?.name ?? ""}
                      onChange={(e) => {
                        setInlineLinkName(e.target.value);
                        const nextLink = linkFieldList.find((f) => f.name === e.target.value);
                        const nextTargetId = nextLink?.link_target_table ?? nextLink?.target_table_id;
                        const nextTable = nextTargetId ? tables.find((t) => t.id === nextTargetId) : undefined;
                        setInlineTargetField(nextTable?.primary_field || nextTable?.fields[0]?.name || "");
                      }}
                    >
                      {linkFieldList.map((lf) => (
                        <option key={lf.name} value={lf.name}>
                          {lf.label} ({lf.name})
                        </option>
                      ))}
                    </select>
                  )}
                </FormField>

                {(type === "Lookup" || type === "Rollup") && (
                  <FormField id="add-field-inline-target-field" label="Target field" required>
                    {(p) =>
                      selectedInlineTargetTable && selectedInlineTargetTable.fields.length > 0 ? (
                        <select
                          {...p}
                          data-testid="add-field-inline-target-select"
                          className={INPUT_CLASS}
                          value={inlineTargetField}
                          onChange={(e) => setInlineTargetField(e.target.value)}
                        >
                          {selectedInlineTargetTable.fields.map((tf) => (
                            <option key={tf.name} value={tf.name}>
                              {tf.label} ({tf.field_type})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          {...p}
                          type="text"
                          data-testid="add-field-inline-target-input"
                          placeholder="e.g. email or amount"
                          className={INPUT_CLASS}
                          value={inlineTargetField}
                          onChange={(e) => setInlineTargetField(e.target.value)}
                        />
                      )
                    }
                  </FormField>
                )}

                {type === "Rollup" && (
                  <FormField id="add-field-inline-rollup-fn" label="Rollup calculation">
                    {(p) => (
                      <select
                        {...p}
                        data-testid="add-field-inline-rollup-select"
                        className={INPUT_CLASS}
                        value={inlineRollupFn}
                        onChange={(e) => setInlineRollupFn(e.target.value as NonNullable<FieldSpec["rollup_function"]>)}
                      >
                        {ROLLUP_FUNCTIONS.map((fn) => (
                          <option key={fn.value} value={fn.value}>
                            {fn.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </FormField>
                )}
              </>
            )}
          </div>
        )}

        {!onPickDerived && type === "Formula" && (
          <div className="space-y-2 rounded-2xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] p-3.5">
            <FormField id="add-field-inline-formula" label="Formula expression" hint="Reference fields with braces, such as {budget} - {spent}." required>
              {(p) => (
                <textarea
                  {...p}
                  rows={2}
                  data-testid="add-field-inline-formula-input"
                  className={`${INPUT_CLASS} font-mono`}
                  value={inlineFormula}
                  onChange={(e) => {
                    setInlineFormula(e.target.value);
                    setError(undefined);
                  }}
                />
              )}
            </FormField>
            {tableFields.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {tableFields.map((tf) => (
                  <button
                    key={tf.name}
                    type="button"
                    onClick={() => setInlineFormula((prev) => `${prev}${prev ? " " : ""}{${tf.name}}`)}
                    className="px-2 py-0.5 rounded-full text-xs font-mono bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] hover:brightness-95 cursor-pointer"
                  >
                    {"{" + tf.name + "}"}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Default Value (plain editable types) */}
        {!NO_DEFAULT_TYPES.has(type) && (
          <FormField
            id="add-field-default"
            label="Default value"
            hint={type === "Checkbox" ? "Optional: true or false." : "Optional starting value for new rows."}
          >
            {(p) => (
              <input
                {...p}
                type="text"
                data-testid="add-field-default-input"
                placeholder={NUMERIC_TYPES.has(type) ? "e.g. 0" : "Leave blank for none"}
                className={INPUT_CLASS}
                value={defaultRaw}
                onChange={(e) => {
                  setDefaultRaw(e.target.value);
                  setError(undefined);
                }}
              />
            )}
          </FormField>
        )}

        {/* Required & Sensitive Toggles */}
        <div className="space-y-2.5 rounded-2xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] p-3.5">
          {!isDerived && (
            <label className="flex items-start gap-2.5 text-sm text-[var(--md-sys-color-on-surface)] cursor-pointer">
              <input
                type="checkbox"
                data-testid="add-field-required-checkbox"
                checked={required}
                onChange={(e) => setRequired(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded accent-[var(--md-sys-color-primary)]"
              />
              <span>Required: a record cannot be saved without it</span>
            </label>
          )}
          <label className="flex items-start gap-2.5 text-sm text-[var(--md-sys-color-on-surface)] cursor-pointer">
            <input
              type="checkbox"
              data-testid="add-field-sensitive-checkbox"
              checked={ferpaSensitive}
              onChange={(e) => setFerpaSensitive(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded accent-[var(--md-sys-color-primary)]"
            />
            <span>Sensitive (FERPA/PHI): restrict access and mask for unauthorized readers</span>
          </label>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--md-sys-color-outline-variant)]/70">
          {openLinkedHandler ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                openLinkedHandler();
              }}
              className="m3-btn-text text-xs px-2 cursor-pointer"
            >
              Link a field from another table instead
            </button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="m3-btn-outlined text-sm cursor-pointer">
              Cancel
            </button>
            <button type="submit" data-testid="add-field-submit-btn" className="m3-btn-filled text-sm cursor-pointer">
              Add field
            </button>
          </div>
        </div>
      </form>
    </Drawer>
  );
};
