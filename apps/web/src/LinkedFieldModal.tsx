import React, { useEffect, useMemo, useState } from "react";
import { apiClient } from "./api";
import { fieldNameFor } from "./AddFieldDrawer";
import type { AppTable, FieldSpec, LinkCardinality, PublishedDataset } from "./types";
import { Banner, Drawer, explainError } from "./ui";

type TargetSource = "table" | "dataset";
type DatasetOption = PublishedDataset & { app_slug?: string; table_id?: string };

export interface LinkedMirrorField {
  targetTableId: string;
  field: FieldSpec;
}

export interface LinkedFieldModalProps {
  isOpen: boolean;
  onClose: () => void;
  tables: AppTable[];
  activeTableId: string;
  initialField?: FieldSpec | null;
  /** Emits the Link FieldSpec and, when two-way mirror is enabled on a same-app table, the reverse Link field metadata. */
  onSave: (field: FieldSpec, mirrorField?: LinkedMirrorField) => void;
  /** Current app slug, used to avoid self-referencing as a synced dataset app. */
  appSlug?: string;
}

const INPUT_CLASS =
  "w-full px-3 py-2 rounded-xl border border-[var(--md-sys-color-outline)] bg-[var(--md-sys-color-surface-container-lowest)] text-sm text-[var(--md-sys-color-on-surface)] placeholder:text-[var(--md-sys-color-on-surface-variant)]/70 focus:outline-none focus:border-[var(--md-sys-color-primary)]";

function initialLinkCardinality(field?: FieldSpec | null): "One" | "Many" {
  if (!field) return "One";
  if (field.link_cardinality === "One" || field.link_cardinality === "Many") {
    return field.link_cardinality;
  }
  if (field.cardinality === "multiple" || field.allow_multiple) return "Many";
  return "One";
}

export const LinkedFieldModal: React.FC<LinkedFieldModalProps> = ({
  isOpen,
  onClose,
  tables,
  activeTableId,
  initialField,
  onSave,
  appSlug,
}) => {
  const activeTable = useMemo(() => tables.find((t) => t.id === activeTableId), [tables, activeTableId]);
  const availableTables = useMemo(() => tables.filter((t) => t.id !== activeTableId), [tables, activeTableId]);
  const defaultTarget = availableTables[0] || tables[0];

  const [sourceMode, setSourceMode] = useState<TargetSource>(
    initialField?.link_target_app || initialField?.linked_dataset_id ? "dataset" : "table"
  );
  const [label, setLabel] = useState<string>(
    initialField?.label || (defaultTarget ? `${defaultTarget.name} Link` : "Linked Record")
  );
  const [targetTableId, setTargetTableId] = useState<string>(
    initialField?.link_target_table || initialField?.target_table_id || defaultTarget?.id || ""
  );
  const [linkCardinality, setLinkCardinality] = useState<"One" | "Many">(initialLinkCardinality(initialField));
  const [twoWayEnabled, setTwoWayEnabled] = useState<boolean>(Boolean(initialField?.link_related_field));
  const [mirrorLabel, setMirrorLabel] = useState<string>(
    initialField?.link_related_field || activeTable?.name || "Linked Records"
  );

  // Synced institutional dataset state
  const [datasets, setDatasets] = useState<DatasetOption[]>([]);
  const [datasetsStatus, setDatasetsStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [datasetsError, setDatasetsError] = useState<string | null>(null);
  const [selectedDatasetId, setSelectedDatasetId] = useState<string>(initialField?.linked_dataset_id || "");

  const selectedTargetTable = tables.find((t) => t.id === targetTableId) || defaultTarget;
  const selectedDataset = useMemo(
    () => datasets.find((d) => d.id === selectedDatasetId) || datasets[0],
    [datasets, selectedDatasetId]
  );

  const [targetDisplayField, setTargetDisplayField] = useState<string>(
    initialField?.target_display_field ||
      selectedTargetTable?.primary_field ||
      selectedTargetTable?.fields[0]?.name ||
      "name"
  );
  const [labelOverride, setLabelOverride] = useState<string>(initialField?.display_label_override || "");

  const [filterEnabled, setFilterEnabled] = useState<boolean>(
    Boolean(initialField?.link_filter && initialField.link_filter.field)
  );
  const [filterField, setFilterField] = useState<string>(
    initialField?.link_filter?.field || selectedTargetTable?.fields[0]?.name || "status"
  );
  const [filterOperator, setFilterOperator] = useState<
    "equals" | "not_equals" | "contains" | "greater_than" | "less_than"
  >(initialField?.link_filter?.operator || "equals");
  const [filterValue, setFilterValue] = useState<string>(initialField?.link_filter?.value || "Active");
  const [formError, setFormError] = useState<string | null>(null);

  const mountedRef = React.useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadDatasets = async () => {
    setDatasetsStatus("loading");
    setDatasetsError(null);
    try {
      const list = (await apiClient.listDatasets()) as DatasetOption[];
      if (!mountedRef.current) return;
      const filtered = appSlug ? list.filter((ds) => ds.app_slug !== appSlug) : list;
      setDatasets(filtered);
      setDatasetsStatus("ready");
      if (filtered.length > 0) {
        const matched = filtered.find(
          (d) =>
            d.id === initialField?.linked_dataset_id ||
            (initialField?.link_target_app &&
              (d.app_slug === initialField.link_target_app || d.id === initialField.link_target_app))
        );
        const chosen = matched ?? filtered[0];
        setSelectedDatasetId(chosen.id);
        setTargetDisplayField(initialField?.target_display_field || chosen.fields[0]?.name || "name");
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setDatasets([]);
      setDatasetsStatus("error");
      setDatasetsError(explainError(err).message);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setFormError(null);
    if (datasetsStatus === "error") {
      setDatasetsStatus("idle");
      setDatasetsError(null);
    }
    if (initialField) {
      const isDatasetLink = Boolean(initialField.link_target_app || initialField.linked_dataset_id);
      setSourceMode(isDatasetLink ? "dataset" : "table");
      setLabel(initialField.label || "");
      const tgtId = initialField.link_target_table || initialField.target_table_id || defaultTarget?.id || "";
      setTargetTableId(tgtId);
      setLinkCardinality(initialLinkCardinality(initialField));
      setTwoWayEnabled(!isDatasetLink && Boolean(initialField.link_related_field));
      setMirrorLabel(initialField.link_related_field || activeTable?.name || "Linked Records");
      setSelectedDatasetId(initialField.linked_dataset_id || "");
      const tgtTable = tables.find((t) => t.id === tgtId) || defaultTarget;
      setTargetDisplayField(
        initialField.target_display_field ||
          tgtTable?.primary_field ||
          tgtTable?.fields[0]?.name ||
          "name"
      );
      setLabelOverride(initialField.display_label_override || "");
      setFilterEnabled(Boolean(initialField.link_filter && initialField.link_filter.field));
      setFilterField(initialField.link_filter?.field || tgtTable?.fields[0]?.name || "status");
      setFilterOperator(initialField.link_filter?.operator || "equals");
      setFilterValue(initialField.link_filter?.value || "Active");
    } else {
      setSourceMode("table");
      setLabel(defaultTarget ? `${defaultTarget.name} Link` : "Linked Record");
      setTargetTableId(defaultTarget?.id || "");
      setLinkCardinality("One");
      setTwoWayEnabled(false);
      setMirrorLabel(activeTable?.name || "Linked Records");
      setSelectedDatasetId("");
      setTargetDisplayField(defaultTarget?.primary_field || defaultTarget?.fields[0]?.name || "name");
      setLabelOverride("");
      setFilterEnabled(false);
      setFilterField(defaultTarget?.fields[0]?.name || "status");
      setFilterOperator("equals");
      setFilterValue("Active");
    }
  }, [isOpen, initialField]);

  useEffect(() => {
    if (!isOpen || sourceMode !== "dataset") return;
    if (datasetsStatus === "idle") {
      void loadDatasets();
    }
  }, [isOpen, sourceMode, datasetsStatus]);

  if (!isOpen) return null;

  const handleTableChange = (newTableId: string) => {
    setTargetTableId(newTableId);
    setFormError(null);
    const newT = tables.find((t) => t.id === newTableId);
    if (newT) {
      setTargetDisplayField(newT.primary_field || newT.fields[0]?.name || "name");
      setFilterField(newT.fields[0]?.name || "status");
    }
  };

  const handleDatasetChange = (newDatasetId: string) => {
    setSelectedDatasetId(newDatasetId);
    setFormError(null);
    const ds = datasets.find((d) => d.id === newDatasetId);
    if (ds) {
      setTargetDisplayField(ds.fields[0]?.name || "name");
      setFilterField(ds.fields[0]?.name || "status");
    }
  };

  const legacyCardinality: LinkCardinality = linkCardinality === "Many" ? "multiple" : "single";
  const existingSourceNames = (activeTable?.fields ?? [])
    .filter((f) => f.name !== initialField?.name)
    .map((f) => f.name);
  const previewSourceFieldName = initialField?.name || fieldNameFor(label.trim() || "Linked Record", existingSourceNames);
  const existingTargetNames = [
    ...(selectedTargetTable?.fields ?? []).map((f) => f.name),
    ...(targetTableId === activeTableId ? [previewSourceFieldName] : []),
  ];
  const computedMirrorDisplayLabel = mirrorLabel.trim() || activeTable?.name || "Linked Records";
  const computedMirrorFieldName =
    initialField?.link_related_field && mirrorLabel.trim() === initialField.link_related_field
      ? initialField.link_related_field
      : fieldNameFor(computedMirrorDisplayLabel, existingTargetNames);

  const sourceTableName = activeTable?.name || "this table";
  const cardinalityPhrase = linkCardinality === "Many" ? "many rows" : "one row";
  const relationshipPreview =
    sourceMode === "dataset"
      ? selectedDataset
        ? `Each row in ${sourceTableName} can link to ${cardinalityPhrase} in synced dataset ${selectedDataset.name} (one-way link).`
        : `Choose a synced institutional dataset to link rows from ${sourceTableName}.`
      : selectedTargetTable
      ? `Each row in ${sourceTableName} can link to ${cardinalityPhrase} in ${selectedTargetTable.name} (${
          twoWayEnabled
            ? `two-way mirror: ${computedMirrorDisplayLabel} on ${selectedTargetTable.name}`
            : "one-way link"
        }).`
      : `Choose a target table to link rows from ${sourceTableName}.`;

  const displayFields =
    sourceMode === "dataset"
      ? (selectedDataset?.fields ?? []).map((f) => ({ name: f.name, label: f.label, field_type: f.field_type || "Text" }))
      : (selectedTargetTable?.fields ?? []).map((f) => ({
          name: f.name,
          label: f.label,
          field_type: f.field_type || "Text",
        }));

  const handleSave = () => {
    setFormError(null);
    const trimmedLabel = label.trim() || "Linked Record";
    const fieldName = initialField?.name || fieldNameFor(trimmedLabel, existingSourceNames);

    if (sourceMode === "dataset") {
      if (!selectedDataset) {
        setFormError("Select a synced institutional dataset before saving.");
        return;
      }
      const targetApp = selectedDataset.app_slug || selectedDataset.id;
      const targetTable = selectedDataset.table_id || selectedDataset.id;
      const linkSpec: FieldSpec = {
        name: fieldName,
        label: trimmedLabel,
        field_type: "Link",
        required: initialField?.required ?? false,
        ferpa_sensitive: initialField?.ferpa_sensitive ?? false,
        link_target_app: targetApp,
        link_target_table: targetTable,
        link_cardinality: linkCardinality,
        link_related_field: undefined,
        linked_dataset_id: selectedDataset.id,
        target_table_id: targetTable,
        target_display_field: targetDisplayField || selectedDataset.fields[0]?.name || "name",
        display_label_override: labelOverride.trim() || undefined,
        cardinality: legacyCardinality,
        allow_multiple: linkCardinality === "Many",
        link_filter:
          filterEnabled && filterField
            ? { field: filterField, operator: filterOperator, value: filterValue }
            : undefined,
      };
      onSave(linkSpec);
      onClose();
      return;
    }

    if (!targetTableId) {
      setFormError("Choose a table to link to.");
      return;
    }

    const mirrorName = twoWayEnabled ? computedMirrorFieldName : undefined;
    const linkSpec: FieldSpec = {
      name: fieldName,
      label: trimmedLabel,
      field_type: "Link",
      required: initialField?.required ?? false,
      ferpa_sensitive: initialField?.ferpa_sensitive ?? false,
      link_target_table: targetTableId,
      link_target_app: undefined,
      link_cardinality: linkCardinality,
      link_related_field: mirrorName,
      target_table_id: targetTableId,
      target_display_field: targetDisplayField,
      display_label_override: labelOverride.trim() || undefined,
      cardinality: legacyCardinality,
      allow_multiple: linkCardinality === "Many",
      link_filter:
        filterEnabled && filterField
          ? { field: filterField, operator: filterOperator, value: filterValue }
          : undefined,
    };

    const mirrorField: LinkedMirrorField | undefined =
      twoWayEnabled && mirrorName
        ? {
            targetTableId,
            field: {
              name: mirrorName,
              label: computedMirrorDisplayLabel,
              field_type: "Link",
              required: false,
              ferpa_sensitive: false,
              link_target_table: activeTableId,
              target_table_id: activeTableId,
              link_cardinality: "Many",
              cardinality: "multiple",
              allow_multiple: true,
              link_related_field: fieldName,
              target_display_field: activeTable?.primary_field || activeTable?.fields[0]?.name,
            },
          }
        : undefined;

    onSave(linkSpec, mirrorField);
    onClose();
  };

  return (
    <Drawer
      open={isOpen}
      onClose={onClose}
      title={initialField ? "Edit Link Field" : "Add Link Field"}
      variant="modal"
      size="lg"
      testId="link-characteristics-modal"
      closeTestId="close-link-modal-btn"
    >
      <div className="space-y-5 text-[var(--md-sys-color-on-surface)]">
        <p className="text-xs text-[var(--md-sys-color-on-surface-variant)]">
          Connect records to another table in this app or to a synced institutional dataset.
        </p>

        {formError && <Banner kind="error">{formError}</Banner>}

        {/* M3 Segmented Target Source Switcher */}
        <div className="space-y-1.5">
          <span className="block text-xs font-semibold text-[var(--md-sys-color-on-surface)]">Target source</span>
          <div
            role="group"
            aria-label="Target source"
            className="grid grid-cols-2 p-1 rounded-full border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container)]"
          >
            <button
              type="button"
              data-testid="link-source-table-btn"
              aria-pressed={sourceMode === "table"}
              onClick={() => {
                setSourceMode("table");
                setFormError(null);
              }}
              className={`py-2 px-3 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
                sourceMode === "table"
                  ? "bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)]"
                  : "text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)]"
              }`}
            >
              Table in this app
            </button>
            <button
              type="button"
              data-testid="link-source-dataset-btn"
              aria-pressed={sourceMode === "dataset"}
              onClick={() => {
                setSourceMode("dataset");
                setTwoWayEnabled(false);
                setFormError(null);
              }}
              className={`py-2 px-3 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
                sourceMode === "dataset"
                  ? "bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)]"
                  : "text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)]"
              }`}
            >
              Synced institutional dataset
            </button>
          </div>
        </div>

        <div className="space-y-4 text-xs">
          {/* Field Label */}
          <div className="space-y-1.5">
            <label htmlFor="link-field-label-input" className="font-semibold text-[var(--md-sys-color-on-surface)] block">
              Field Label
            </label>
            <input
              id="link-field-label-input"
              type="text"
              data-testid="link-field-label-input"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. Lead Investigator"
              className={INPUT_CLASS}
            />
          </div>

          {/* Target Table OR Synced Institutional Dataset */}
          {sourceMode === "table" ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <label
                  htmlFor="link-target-table-select"
                  className="font-semibold text-[var(--md-sys-color-on-surface)] block"
                >
                  Link to Table
                </label>
                <select
                  id="link-target-table-select"
                  data-testid="link-target-table-select"
                  value={targetTableId}
                  onChange={(e) => handleTableChange(e.target.value)}
                  className={`${INPUT_CLASS} cursor-pointer`}
                >
                  {tables.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.icon ? `${t.icon} ` : ""}
                      {t.name} ({t.fields.length} fields){t.id === activeTableId ? " · this table" : ""}
                    </option>
                  ))}
                </select>
              </div>

              {/* Optional Two-Way Back-Link Mirror */}
              <div className="rounded-2xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] p-3.5 space-y-2.5">
                <label className="flex items-start gap-2.5 text-xs font-medium text-[var(--md-sys-color-on-surface)] cursor-pointer">
                  <input
                    type="checkbox"
                    data-testid="link-two-way-checkbox"
                    checked={twoWayEnabled}
                    onChange={(e) => setTwoWayEnabled(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded accent-[var(--md-sys-color-primary)]"
                  />
                  <span>
                    <strong className="block font-semibold">Add two-way back-link field on target table</strong>
                    <span className="text-[var(--md-sys-color-on-surface-variant)]">
                      Keeps linked rows in sync from both {sourceTableName} and {selectedTargetTable?.name || "the target table"}.
                    </span>
                  </span>
                </label>

                {twoWayEnabled && (
                  <div className="space-y-1.5 pl-6">
                    <label
                      htmlFor="link-mirror-field-input"
                      className="font-semibold text-[var(--md-sys-color-on-surface)] block"
                    >
                      Mirror field label on {selectedTargetTable?.name || "target table"}
                    </label>
                    <input
                      id="link-mirror-field-input"
                      type="text"
                      data-testid="link-mirror-field-input"
                      value={mirrorLabel}
                      onChange={(e) => setMirrorLabel(e.target.value)}
                      placeholder={activeTable?.name || "Grants"}
                      className={INPUT_CLASS}
                    />
                    <p className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                      Manifest key: <code className="font-mono">{computedMirrorFieldName}</code>
                    </p>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <label
                htmlFor="link-target-dataset-select"
                className="font-semibold text-[var(--md-sys-color-on-surface)] block"
              >
                Synced institutional dataset
              </label>

              {datasetsStatus === "loading" && (
                <div
                  role="status"
                  className="px-3.5 py-3 rounded-2xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-xs text-[var(--md-sys-color-on-surface-variant)]"
                >
                  Loading institutional datasets…
                </div>
              )}

              {datasetsStatus === "error" && (
                <Banner kind="error">
                  <div className="space-y-2">
                    <p>{datasetsError || "Could not load synced datasets."}</p>
                    <button
                      type="button"
                      data-testid="link-datasets-retry-btn"
                      onClick={() => void loadDatasets()}
                      className="m3-btn-tonal text-xs cursor-pointer"
                    >
                      Retry
                    </button>
                  </div>
                </Banner>
              )}

              {datasetsStatus === "ready" && datasets.length === 0 && (
                <Banner kind="info">
                  No synced institutional datasets are available yet. Ask an administrator to publish or sync one.
                </Banner>
              )}

              {datasetsStatus === "ready" && datasets.length > 0 && (
                <>
                  <select
                    id="link-target-dataset-select"
                    data-testid="link-target-dataset-select"
                    value={selectedDataset?.id || ""}
                    onChange={(e) => handleDatasetChange(e.target.value)}
                    className={`${INPUT_CLASS} cursor-pointer`}
                  >
                    {datasets.map((ds) => (
                      <option key={ds.id} value={ds.id}>
                        {ds.name} ({ds.department || ds.organization} · {ds.fields.length} fields)
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                    Synced datasets are read-only, so links to them are always one-way.
                  </p>
                </>
              )}
            </div>
          )}

          {/* Cardinality (One vs Many) */}
          <div className="space-y-2 pt-2 border-t border-[var(--md-sys-color-outline-variant)]/70">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[var(--md-sys-color-on-surface)]">
                Cardinality (Link Multiple Records)
              </span>
              <label className="inline-flex items-center gap-1.5 text-xs text-[var(--md-sys-color-on-surface-variant)] cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="link-allow-multiple-checkbox"
                  checked={linkCardinality === "Many"}
                  onChange={(e) => setLinkCardinality(e.target.checked ? "Many" : "One")}
                  className="rounded accent-[var(--md-sys-color-primary)] h-4 w-4"
                />
                <span>Allow linking to multiple records</span>
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                data-testid="link-cardinality-single"
                aria-pressed={linkCardinality === "One"}
                onClick={() => setLinkCardinality("One")}
                className={`py-2.5 px-3 rounded-xl border text-left cursor-pointer transition-colors ${
                  linkCardinality === "One"
                    ? "border-[var(--md-sys-color-primary)] bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] font-semibold"
                    : "border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface-variant)]"
                }`}
              >
                <div className="text-xs font-semibold">Single Record (One)</div>
                <div className="text-[11px] opacity-80 mt-0.5">e.g. Primary Lead, Sponsor</div>
              </button>
              <button
                type="button"
                data-testid="link-cardinality-multiple"
                aria-pressed={linkCardinality === "Many"}
                onClick={() => setLinkCardinality("Many")}
                className={`py-2.5 px-3 rounded-xl border text-left cursor-pointer transition-colors ${
                  linkCardinality === "Many"
                    ? "border-[var(--md-sys-color-primary)] bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] font-semibold"
                    : "border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface-variant)]"
                }`}
              >
                <div className="text-xs font-semibold">Multiple Records (Many)</div>
                <div className="text-[11px] opacity-80 mt-0.5">e.g. Co-Investigators, Allocations</div>
              </button>
            </div>
          </div>

          {/* Display Field & Label Override */}
          <div className="grid grid-cols-2 gap-3 pt-2 border-t border-[var(--md-sys-color-outline-variant)]/70">
            <div className="space-y-1">
              <label
                htmlFor="link-display-field-select"
                className="font-semibold text-[var(--md-sys-color-on-surface)] block"
              >
                Target Display Field
              </label>
              <select
                id="link-display-field-select"
                data-testid="link-display-field-select"
                value={targetDisplayField}
                onChange={(e) => setTargetDisplayField(e.target.value)}
                className={`${INPUT_CLASS} text-xs cursor-pointer`}
              >
                {displayFields.map((f) => (
                  <option key={f.name} value={f.name}>
                    {f.label} ({f.field_type})
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label
                htmlFor="link-label-override-input"
                className="font-semibold text-[var(--md-sys-color-on-surface)] block"
              >
                Label Override / Prefix
              </label>
              <input
                id="link-label-override-input"
                type="text"
                data-testid="link-label-override-input"
                value={labelOverride}
                onChange={(e) => setLabelOverride(e.target.value)}
                placeholder="e.g. Lead PI: "
                className={`${INPUT_CLASS} text-xs`}
              />
            </div>
          </div>

          {/* Filter Linked Records */}
          <div className="space-y-2 pt-2 border-t border-[var(--md-sys-color-outline-variant)]/70">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[var(--md-sys-color-on-surface)]">Filter Linked Records</span>
              <label className="inline-flex items-center gap-1.5 text-xs text-[var(--md-sys-color-on-surface-variant)] cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="link-filter-enable-checkbox"
                  checked={filterEnabled}
                  onChange={(e) => setFilterEnabled(e.target.checked)}
                  className="rounded accent-[var(--md-sys-color-primary)] h-4 w-4"
                />
                <span>Limit record selection with filter</span>
              </label>
            </div>

            {filterEnabled && (
              <div className="p-3 rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)] grid grid-cols-3 gap-2">
                <div>
                  <label htmlFor="link-filter-field-select" className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] block mb-1">
                    Where field
                  </label>
                  <select
                    id="link-filter-field-select"
                    data-testid="link-filter-field-select"
                    value={filterField}
                    onChange={(e) => setFilterField(e.target.value)}
                    className={`${INPUT_CLASS} py-1.5 text-xs`}
                  >
                    {displayFields.map((f) => (
                      <option key={f.name} value={f.name}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="link-filter-operator-select" className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] block mb-1">
                    Operator
                  </label>
                  <select
                    id="link-filter-operator-select"
                    data-testid="link-filter-operator-select"
                    value={filterOperator}
                    onChange={(e) =>
                      setFilterOperator(
                        e.target.value as "equals" | "not_equals" | "contains" | "greater_than" | "less_than"
                      )
                    }
                    className={`${INPUT_CLASS} py-1.5 text-xs`}
                  >
                    <option value="equals">equals</option>
                    <option value="not_equals">does not equal</option>
                    <option value="contains">contains</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="link-filter-value-input" className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] block mb-1">
                    Value
                  </label>
                  <input
                    id="link-filter-value-input"
                    type="text"
                    data-testid="link-filter-value-input"
                    value={filterValue}
                    onChange={(e) => setFilterValue(e.target.value)}
                    placeholder="e.g. Physics or Active"
                    className={`${INPUT_CLASS} py-1.5 text-xs`}
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Live Plain-English Relationship Preview Card */}
        <div
          data-testid="link-relationship-preview"
          role="status"
          aria-live="polite"
          className="rounded-2xl border border-[var(--md-sys-color-primary)]/25 bg-[var(--md-sys-color-primary-container)]/50 px-4 py-3 text-xs text-[var(--md-sys-color-on-primary-container)]"
        >
          <span className="block text-[11px] font-semibold uppercase tracking-wider opacity-80 mb-0.5">
            Relationship preview
          </span>
          <p className="font-medium leading-relaxed">{relationshipPreview}</p>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[var(--md-sys-color-outline-variant)]/70">
          <button
            type="button"
            data-testid="cancel-link-field-btn"
            onClick={onClose}
            className="m3-btn-outlined text-xs cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="save-linked-field-btn"
            onClick={handleSave}
            disabled={sourceMode === "dataset" && (datasetsStatus === "loading" || !selectedDataset)}
            className="m3-btn-filled text-xs cursor-pointer"
          >
            {initialField ? "Update Link Field" : "Create Link Field"}
          </button>
        </div>
      </div>
    </Drawer>
  );
};
