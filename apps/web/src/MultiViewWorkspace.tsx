import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ManifestRenderer } from "./ManifestRenderer";
import {
  type AppManifest,
  type AppTable,
  type AppView,
  type CompoundFilter,
  type FieldSpec,
  type FieldType,
  type FilterClause,
  type RegisteredApp,
  type RowDensity,
  type SortRule,
} from "./types";
import { DataGrid } from "./DataGrid";
import { DataShapingToolbar } from "./DataShapingToolbar";
import { useAppRecords } from "./useAppRecords";
import { apiClient, type AppRecord } from "./api";
import { AppActivity } from "./RecordHistory";
import { RecordDrillInDrawer, type DrillInEntry } from "./RecordDrillInDrawer";
import { WorkbookTableBar } from "./WorkbookTableBar";
import { CreateTableModal } from "./CreateTableModal";
import { AddFieldDrawer, fieldNameFor, type DerivedFieldKind } from "./AddFieldDrawer";
import { LinkedFieldModal, type LinkedMirrorField } from "./LinkedFieldModal";
import { DerivedFieldModal } from "./DerivedFieldModal";
import { ImportWizard } from "./ImportWizard";
import { NewRecordDrawer, requiredFields } from "./NewRecordDrawer";
import type { RecordDetailDrawerProps } from "./RecordDetailDrawer";
import { Banner, ConfirmAction, Drawer, ErrorState, explainError, PresenceAvatars, Toast } from "./ui";

export interface MultiViewWorkspaceProps {
  app: RegisteredApp;
  onBack: () => void;
  onOpenStudio: () => void;
  onRecordCreated?: (record: Record<string, unknown>) => void;
  /** Owners and admins see the app's activity feed. */
  canSeeActivity?: boolean;
  /** Allows inline table/column schema editing in the workbook. Defaults to true. */
  canEditSchema?: boolean;
  /** Notifies the host (e.g. PublishedAppView) when the manifest is updated live. */
  onManifestUpdated?: (manifest: AppManifest) => void;
  /** Optional viewer context for RecordDetailDrawer tabs (History, Comments, Disclosures). */
  viewer?: RecordDetailDrawerProps["viewer"];
}

type TabularViewMode = "grid" | "kanban" | "calendar" | "gallery" | "form";

interface TabularRecord {
  id: string;
  [key: string]: unknown;
}

const CHANGEABLE_FIELD_TYPES: FieldType[] = [
  "Text",
  "LongText",
  "Number",
  "Currency",
  "Percent",
  "Rating",
  "Date",
  "DateTime",
  "Duration",
  "Select",
  "MultiSelect",
  "Checkbox",
  "Email",
  "Phone",
  "Url",
  "Collaborator",
  "Unit",
  "Attachment",
  "Link",
  "Lookup",
  "Rollup",
  "Count",
  "Formula",
];

const DERIVED_FIELD_TYPES = new Set<FieldType>(["Lookup", "Rollup", "Count", "Formula"]);

function flattenRecord(r: AppRecord): TabularRecord {
  const entries = Object.entries(r.data ?? {}).filter(([k]) => k !== "_table_id");
  return { id: r.id, ...Object.fromEntries(entries) };
}

function isEmptyCellValue(val: unknown): boolean {
  if (val === null || val === undefined || val === "") return true;
  if (Array.isArray(val) && val.length === 0) return true;
  return false;
}

function matchesClause(row: TabularRecord, clause: FilterClause): boolean {
  const val = row[clause.field_name];
  if (clause.operator === "is_empty") return isEmptyCellValue(val);
  if (clause.operator === "is_not_empty") return !isEmptyCellValue(val);

  const needle = clause.value.trim();
  if (!needle) return true;

  const rawText = Array.isArray(val) ? val.map(String).join(", ") : String(val ?? "");
  const left = rawText.toLowerCase();
  const right = needle.toLowerCase();

  switch (clause.operator) {
    case "equals":
      return left === right;
    case "not_equals":
      return left !== right;
    case "contains":
      return left.includes(right);
    case "not_contains":
      return !left.includes(right);
    case "greater_than": {
      const a = Number(val);
      const b = Number(needle);
      return !Number.isNaN(a) && !Number.isNaN(b) ? a > b : left > right;
    }
    case "less_than": {
      const a = Number(val);
      const b = Number(needle);
      return !Number.isNaN(a) && !Number.isNaN(b) ? a < b : left < right;
    }
    default:
      return true;
  }
}

function matchesCompoundFilter(row: TabularRecord, filter: CompoundFilter): boolean {
  if (!filter.clauses || filter.clauses.length === 0) return true;
  if (filter.conjunction === "OR") {
    return filter.clauses.some((clause) => matchesClause(row, clause));
  }
  return filter.clauses.every((clause) => matchesClause(row, clause));
}

function compareValues(a: unknown, b: unknown): number {
  const emptyA = isEmptyCellValue(a);
  const emptyB = isEmptyCellValue(b);
  if (emptyA && emptyB) return 0;
  if (emptyA) return 1;
  if (emptyB) return -1;
  const numA = typeof a === "number" ? a : Number(a);
  const numB = typeof b === "number" ? b : Number(b);
  if (!Number.isNaN(numA) && !Number.isNaN(numB) && String(a).trim() !== "" && String(b).trim() !== "") {
    return numA - numB;
  }
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

function syncViewsWithTables(views: AppView[], updatedTables: AppTable[]): AppView[] {
  const tableMap = new Map(updatedTables.map((t) => [t.id, t]));
  return views.map((v) => {
    const targetTable = v.table_id ? tableMap.get(v.table_id) : updatedTables[0];
    if (!targetTable || !v.fields) return v;
    return { ...v, fields: targetTable.fields };
  });
}

export const MultiViewWorkspace: React.FC<MultiViewWorkspaceProps> = ({
  app,
  onBack,
  onOpenStudio,
  onRecordCreated,
  canSeeActivity = false,
  canEditSchema = true,
  onManifestUpdated,
  viewer,
}) => {
  const [localManifest, setLocalManifest] = useState<AppManifest>(app.manifest);
  useEffect(() => {
    setLocalManifest(app.manifest);
  }, [app.slug, app.manifest]);

  const tables = localManifest.tables ?? [];
  const defaultTableId = localManifest.views?.[0]?.table_id ?? tables[0]?.id ?? "";

  const [activeTableId, setActiveTableId] = useState<string>(defaultTableId);
  useEffect(() => {
    const currentTables = localManifest.tables ?? [];
    if (currentTables.length > 0 && !currentTables.some((t) => t.id === activeTableId)) {
      setActiveTableId(localManifest.views?.[0]?.table_id ?? currentTables[0].id);
    } else if (!activeTableId && defaultTableId) {
      setActiveTableId(defaultTableId);
    }
  }, [app.slug, localManifest, activeTableId, defaultTableId]);

  const [viewMode, setViewMode] = useState<TabularViewMode>("grid");
  const [showActivity, setShowActivity] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [drillEntry, setDrillEntry] = useState<DrillInEntry | null>(null);
  const [focusedRecordId, setFocusedRecordId] = useState<string | null>(null);

  // Per-table view chrome state (sort_rules, hidden_columns, frozen_through, column_order, widths, summary, density, grouping)
  const [viewChromeByTable, setViewChromeByTable] = useState<Record<string, Partial<AppView>>>({});
  const savedViewVersionsRef = useRef<Record<string, number>>({});

  // Filtering & shaping popovers
  const [compoundFilter, setCompoundFilter] = useState<CompoundFilter>({ conjunction: "AND", clauses: [] });
  const [isFilterPopoverOpen, setIsFilterPopoverOpen] = useState(false);
  const [isSortPopoverOpen, setIsSortPopoverOpen] = useState(false);

  // Schema editing drawers & modals
  const [createTableOpen, setCreateTableOpen] = useState(false);
  const [newTableName, setNewTableName] = useState("");
  const [newTableIcon, setNewTableIcon] = useState("📋");

  const [addFieldOpen, setAddFieldOpen] = useState(false);
  const [insertFieldAtIndex, setInsertFieldAtIndex] = useState<number | null>(null);

  const [linkedModalOpen, setLinkedModalOpen] = useState(false);
  const [editingLinkField, setEditingLinkField] = useState<FieldSpec | null>(null);

  const [derivedModalOpen, setDerivedModalOpen] = useState(false);
  const [derivedInitialKind, setDerivedInitialKind] = useState<DerivedFieldKind>("Lookup");
  const [editingDerivedField, setEditingDerivedField] = useState<FieldSpec | null>(null);

  const [activeHeaderMenu, setActiveHeaderMenu] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [pendingDeleteField, setPendingDeleteField] = useState<FieldSpec | null>(null);

  const [importWizardOpen, setImportWizardOpen] = useState(false);

  // Schema persistence feedback
  const [schemaToast, setSchemaToast] = useState<string | null>(null);
  const [proposalNotice, setProposalNotice] = useState<string | null>(null);
  const [schemaError, setSchemaError] = useState<unknown>(null);

  // Keep single-table apps on /apps/{slug}/records for full compatibility with single-table routes/tests;
  // multi-table workbooks (and any non-default tab) scope via /apps/{slug}/tables/{tableId}/records.
  const scopedTableId =
    tables.length > 1 || (activeTableId && activeTableId !== defaultTableId)
      ? activeTableId || undefined
      : undefined;

  const {
    records: stored,
    loading,
    error,
    notice,
    clearNotice,
    reload,
    create,
    save,
    saveBatch,
    undoBatch,
    remove,
    updatedByOthers,
    outsideChanges,
    refresh,
    liveNotice,
    clearLiveNotice,
    changedUnderEdit,
    setEditing,
    present,
  } = useAppRecords(app.slug, scopedTableId);

  const [actionError, setActionError] = useState<string | null>(null);

  const records: TabularRecord[] = useMemo(() => stored.map(flattenRecord), [stored]);

  const run = useCallback((work: Promise<unknown>) => {
    setActionError(null);
    work.catch((e: unknown) => setActionError(e instanceof Error ? e.message : "That change could not be saved."));
  }, []);

  // Scroll a focused record into view after switching table tabs from drill-in
  useEffect(() => {
    if (!focusedRecordId || loading) return;
    const match = records.find((r) => r.id === focusedRecordId);
    if (!match) return;
    const el = document.querySelector(`[data-testid^="cell-${focusedRecordId}-"]`);
    if (el && typeof (el as HTMLElement).scrollIntoView === "function") {
      (el as HTMLElement).scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [focusedRecordId, loading, records]);

  const shownTable = tables.find((t) => t.id === activeTableId) ?? tables[0];
  const activeView = useMemo(() => {
    const views = localManifest.views ?? [];
    return (
      views.find((v) => v.table_id === activeTableId) ??
      (activeTableId === defaultTableId ? views[0] : undefined)
    );
  }, [localManifest.views, activeTableId, defaultTableId]);

  const fields = shownTable?.fields ?? activeView?.fields ?? [];
  const effectiveTableId = shownTable?.id ?? activeTableId ?? "main";

  const effectiveActiveTable: AppTable = useMemo(
    () =>
      shownTable
        ? { ...shownTable, fields, records }
        : {
            id: effectiveTableId,
            name: app.title,
            slug: app.slug,
            primary_field: fields[0]?.name,
            fields,
            records,
          },
    [shownTable, fields, records, effectiveTableId, app.title, app.slug]
  );

  const tablesWithActiveRecords: AppTable[] = useMemo(() => {
    if (tables.length === 0) return [effectiveActiveTable];
    return tables.map((t) => (t.id === effectiveTableId ? { ...t, records } : t));
  }, [tables, effectiveTableId, records, effectiveActiveTable]);

  const activeLinkFields = useMemo(
    () => fields.filter((f) => f.field_type === "Link" || f.field_type === "Relation"),
    [fields]
  );

  // Merge active view defaults with local per-table chrome state
  const activeViewChrome: Partial<AppView> = useMemo(() => {
    const overrides = viewChromeByTable[effectiveTableId] ?? {};
    return {
      sort_rules: overrides.sort_rules ?? activeView?.sort_rules ?? [],
      hidden_columns: overrides.hidden_columns ?? activeView?.hidden_columns ?? [],
      frozen_through: overrides.frozen_through !== undefined ? overrides.frozen_through : activeView?.frozen_through,
      column_order: overrides.column_order ?? activeView?.column_order,
      column_widths: overrides.column_widths ?? activeView?.column_widths,
      column_summary: overrides.column_summary ?? activeView?.column_summary,
      row_density: overrides.row_density ?? activeView?.row_density ?? "medium",
      group_by_field: overrides.group_by_field !== undefined ? overrides.group_by_field : activeView?.group_by_field,
    };
  }, [viewChromeByTable, effectiveTableId, activeView]);

  const sortRules = activeViewChrome.sort_rules ?? [];
  const rowDensity: RowDensity = activeViewChrome.row_density ?? "medium";
  const groupByField = activeViewChrome.group_by_field ?? null;
  const hiddenColumns = activeViewChrome.hidden_columns ?? [];

  // Reset transient table-scoped UI popovers when switching tabs
  const handleSelectTable = useCallback((nextTableId: string) => {
    setActiveTableId(nextTableId);
    setActiveHeaderMenu(null);
    setIsFilterPopoverOpen(false);
    setIsSortPopoverOpen(false);
    setCompoundFilter({ conjunction: "AND", clauses: [] });
    setSearchQuery("");
    setFocusedRecordId(null);
  }, []);

  // Persist view chrome changes immediately locally and via PUT /apps/{slug}/views/{id} when saved view exists
  const handleViewChange = useCallback(
    (patch: Partial<AppView>) => {
      setViewChromeByTable((prev) => ({
        ...prev,
        [effectiveTableId]: {
          ...(prev[effectiveTableId] ?? {}),
          ...patch,
        },
      }));

      if (!activeView?.id) return;

      const viewId = activeView.id;
      const mergedConfig: Record<string, unknown> = {
        sort_rules: patch.sort_rules ?? activeViewChrome.sort_rules ?? [],
        hidden_columns: patch.hidden_columns ?? activeViewChrome.hidden_columns ?? [],
        frozen_through: patch.frozen_through !== undefined ? patch.frozen_through : activeViewChrome.frozen_through,
        column_order: patch.column_order ?? activeViewChrome.column_order,
        column_widths: patch.column_widths ?? activeViewChrome.column_widths,
        column_summary: patch.column_summary ?? activeViewChrome.column_summary,
        row_density: patch.row_density ?? activeViewChrome.row_density,
        group_by_field: patch.group_by_field !== undefined ? patch.group_by_field : activeViewChrome.group_by_field,
        filters: patch.filters ?? compoundFilter,
      };
      const knownVersion =
        savedViewVersionsRef.current[viewId] ??
        (activeView as AppView & { version?: number }).version ??
        1;

      void apiClient
        .updateView(app.slug, viewId, {
          name: activeView.title || effectiveActiveTable.name || "All records",
          config: mergedConfig,
          version: knownVersion,
        })
        .then((res) => {
          const nextVer =
            res?.view?.version ??
            (res as unknown as { version?: number })?.version ??
            knownVersion + 1;
          savedViewVersionsRef.current[viewId] = nextVer;
        })
        .catch((err) => {
          setActionError(explainError(err).message);
        });
    },
    [effectiveTableId, activeView, activeViewChrome, compoundFilter, app.slug, effectiveActiveTable.name]
  );

  // Persist manifest schema updates via PUT /apps/{slug} handling 200 live vs 202 proposal vs error
  const persistManifestUpdate = useCallback(
    async (
      nextManifest: AppManifest
    ): Promise<{ status: "live"; manifest: AppManifest } | { status: "pending" } | { status: "error" }> => {
      setSchemaError(null);
      try {
        const known = (localManifest as AppManifest & { version?: number }).version;
        const version = typeof known === "number" ? known : (await apiClient.getApp(app.slug))?.version;

        const cleanTables = (nextManifest.tables ?? []).map(({ records: _rec, ...rest }) => rest);
        const syncedViews = syncViewsWithTables(nextManifest.views ?? [], cleanTables);

        const payload: Record<string, unknown> = {
          ...nextManifest,
          tables: cleanTables,
          views: syncedViews,
          ...(version !== undefined ? { version } : {}),
        };

        const { status, data } = await apiClient.updateApp(app.slug, payload);
        if (status === 202) {
          setProposalNotice("Submitted as a proposal for approval. Changes go live once approved.");
          return { status: "pending" };
        }

        const mergedManifest: AppManifest = {
          ...nextManifest,
          tables: cleanTables,
          views: syncedViews,
          ...(data && typeof data === "object" ? data : {}),
        };
        setProposalNotice(null);
        setLocalManifest(mergedManifest);
        onManifestUpdated?.(mergedManifest);
        setSchemaToast("Schema updated");
        return { status: "live", manifest: mergedManifest };
      } catch (err) {
        setSchemaError(err);
        return { status: "error" };
      }
    },
    [localManifest, app.slug, onManifestUpdated]
  );

  // Add Table handler (CreateTableModal)
  const handleAddNewTable = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newTableName.trim();
    if (!cleanName) return;

    const existingIds = tables.map((t) => t.id);
    const newId = fieldNameFor(cleanName, existingIds);
    const newTable: AppTable = {
      id: newId,
      name: cleanName,
      slug: newId.replace(/_/g, "-"),
      icon: newTableIcon.trim() || "📋",
      primary_field: "name",
      fields: [
        {
          name: "name",
          label: "Name",
          field_type: "Text",
          required: false,
          ferpa_sensitive: false,
        },
      ],
    };

    const nextManifest: AppManifest = {
      ...localManifest,
      tables: [...tables, newTable],
    };
    const outcome = await persistManifestUpdate(nextManifest);
    if (outcome.status === "live") {
      setCreateTableOpen(false);
      setNewTableName("");
      setNewTableIcon("📋");
      handleSelectTable(newTable.id);
    } else if (outcome.status === "pending") {
      setCreateTableOpen(false);
      setNewTableName("");
      setNewTableIcon("📋");
    }
  };

  // Helper to update the active table's fields (and optional target table mirror field)
  const commitTableFieldsUpdate = useCallback(
    async (
      mutateFields: (currentFields: FieldSpec[]) => FieldSpec[],
      mirrorField?: LinkedMirrorField
    ) => {
      const nextTables: AppTable[] = tables.map((t) => {
        let nextFields = t.fields;
        if (t.id === effectiveTableId) {
          nextFields = mutateFields(nextFields);
        }
        if (mirrorField && t.id === mirrorField.targetTableId) {
          const exists = nextFields.some((f) => f.name === mirrorField.field.name);
          nextFields = exists
            ? nextFields.map((f) => (f.name === mirrorField.field.name ? mirrorField.field : f))
            : [...nextFields, mirrorField.field];
        }
        return nextFields === t.fields ? t : { ...t, fields: nextFields };
      });

      const nextManifest: AppManifest = {
        ...localManifest,
        tables: nextTables,
      };
      return persistManifestUpdate(nextManifest);
    },
    [tables, effectiveTableId, localManifest, persistManifestUpdate]
  );

  // Add plain/inline field from AddFieldDrawer
  const handleAddField = (field: FieldSpec) => {
    const idx = insertFieldAtIndex;
    setInsertFieldAtIndex(null);
    void commitTableFieldsUpdate((cur) => {
      if (idx !== null && idx >= 0 && idx <= cur.length) {
        const copy = [...cur];
        copy.splice(idx, 0, field);
        return copy;
      }
      return [...cur, field];
    });
  };

  // Save Link field (+ optional two-way mirror) from LinkedFieldModal
  const handleSaveLinkedField = (field: FieldSpec, mirrorField?: LinkedMirrorField) => {
    const editing = editingLinkField;
    const idx = insertFieldAtIndex;
    setEditingLinkField(null);
    setInsertFieldAtIndex(null);
    void commitTableFieldsUpdate((cur) => {
      if (editing) {
        return cur.map((f) => (f.name === editing.name ? field : f));
      }
      if (idx !== null && idx >= 0 && idx <= cur.length) {
        const copy = [...cur];
        copy.splice(idx, 0, field);
        return copy;
      }
      return [...cur, field];
    }, mirrorField);
  };

  // Save Derived field (Lookup / Rollup / Count / Formula) from DerivedFieldModal
  const handleSaveDerivedField = (field: FieldSpec) => {
    const editing = editingDerivedField;
    const idx = insertFieldAtIndex;
    setEditingDerivedField(null);
    setInsertFieldAtIndex(null);
    void commitTableFieldsUpdate((cur) => {
      if (editing) {
        return cur.map((f) => (f.name === editing.name ? field : f));
      }
      if (idx !== null && idx >= 0 && idx <= cur.length) {
        const copy = [...cur];
        copy.splice(idx, 0, field);
        return copy;
      }
      return [...cur, field];
    });
  };

  // Header Menu schema actions
  const handleHeaderMenuChange = useCallback(
    (fieldName: string | null) => {
      setActiveHeaderMenu(fieldName);
      if (fieldName) {
        const found = fields.find((f) => f.name === fieldName);
        if (found) setRenameDraft(found.label);
      }
    },
    [fields]
  );

  const handleRenameColumn = (field: FieldSpec, close: () => void) => {
    const nextLabel = renameDraft.trim();
    if (!nextLabel || nextLabel === field.label) {
      close();
      return;
    }
    close();
    void commitTableFieldsUpdate((cur) =>
      cur.map((f) => (f.name === field.name ? { ...f, label: nextLabel } : f))
    );
  };

  const handleChangeFieldType = (field: FieldSpec, nextType: FieldType, close: () => void) => {
    if (nextType === field.field_type) return;
    close();
    if (nextType === "Link") {
      setEditingLinkField(field);
      setLinkedModalOpen(true);
      return;
    }
    if (DERIVED_FIELD_TYPES.has(nextType)) {
      setEditingDerivedField(field);
      setDerivedInitialKind(nextType as DerivedFieldKind);
      setDerivedModalOpen(true);
      return;
    }
    void commitTableFieldsUpdate((cur) =>
      cur.map((f) => (f.name === field.name ? { ...f, field_type: nextType } : f))
    );
  };

  const handleConfirmDeleteColumn = async () => {
    if (!pendingDeleteField) return;
    const targetName = pendingDeleteField.name;
    const outcome = await commitTableFieldsUpdate((cur) => cur.filter((f) => f.name !== targetName));
    if (outcome.status === "error") {
      throw new Error("Could not delete column. Review the error and try again.");
    }
    if (outcome.status === "live") {
      setViewChromeByTable((prev) => {
        const cur = prev[effectiveTableId];
        if (!cur) return prev;
        return {
          ...prev,
          [effectiveTableId]: {
            ...cur,
            column_order: cur.column_order?.filter((n) => n !== targetName),
            hidden_columns: cur.hidden_columns?.filter((n) => n !== targetName),
            sort_rules: cur.sort_rules?.filter((r) => r.field_name !== targetName),
            column_widths: cur.column_widths?.filter(([n]) => n !== targetName),
            column_summary: cur.column_summary?.filter(([n]) => n !== targetName),
            frozen_through: cur.frozen_through === targetName ? undefined : cur.frozen_through,
          },
        };
      });
    }
    setPendingDeleteField(null);
  };

  // Filter & Sort shaping handlers
  const handleHeaderFilter = useCallback(
    (fieldName: string) => {
      setCompoundFilter((prev) => {
        const alreadyOpen = prev.clauses.some((c) => c.field_name === fieldName && c.value.trim() === "");
        if (alreadyOpen) return prev;
        return {
          ...prev,
          clauses: [
            ...prev.clauses,
            {
              id: `flt-${Date.now()}-${prev.clauses.length}`,
              field_name: fieldName,
              operator: "contains",
              value: "",
            },
          ],
        };
      });
      setIsFilterPopoverOpen(true);
      setIsSortPopoverOpen(false);
    },
    []
  );

  const handleUpdateFilterClause = (id: string, updates: Partial<FilterClause>) => {
    setCompoundFilter((prev) => ({
      ...prev,
      clauses: prev.clauses.map((c) => (c.id === id ? { ...c, ...updates } : c)),
    }));
  };

  const handleRemoveFilterClause = (id: string) => {
    setCompoundFilter((prev) => ({
      ...prev,
      clauses: prev.clauses.filter((c) => c.id !== id),
    }));
  };

  const handleAddFilterClause = () => {
    const firstField = fields[0]?.name ?? "name";
    setCompoundFilter((prev) => ({
      ...prev,
      clauses: [
        ...prev.clauses,
        { id: `flt-${Date.now()}-${prev.clauses.length}`, field_name: firstField, operator: "contains", value: "" },
      ],
    }));
  };

  const setSortRulesFromToolbar: React.Dispatch<React.SetStateAction<SortRule[]>> = (updater) => {
    const next = typeof updater === "function" ? updater(sortRules) : updater;
    handleViewChange({ sort_rules: next });
  };

  const handleUpdateSortRule = (id: string, updates: Partial<SortRule>) => {
    handleViewChange({
      sort_rules: sortRules.map((r) => (r.id === id ? { ...r, ...updates } : r)),
    });
  };

  const handleRemoveSortRule = (id: string) => {
    handleViewChange({
      sort_rules: sortRules.filter((r) => r.id !== id),
    });
  };

  const handleAddSortRule = () => {
    const firstField = fields[0]?.name ?? "name";
    handleViewChange({
      sort_rules: [
        ...sortRules,
        { id: `sort-${Date.now()}-${sortRules.length}`, field_name: firstField, direction: "asc" },
      ],
    });
  };

  // Filtered and sorted records
  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matched = records.filter((r) => {
      if (q && !Object.values(r).some((v) => String(v ?? "").toLowerCase().includes(q))) {
        return false;
      }
      return matchesCompoundFilter(r, compoundFilter);
    });

    const activeSorts: SortRule[] = [
      ...(groupByField ? [{ id: "__group__", field_name: groupByField, direction: "asc" as const }] : []),
      ...sortRules,
    ];
    if (activeSorts.length === 0) return matched;

    return [...matched].sort((a, b) => {
      for (const rule of activeSorts) {
        const diff = compareValues(a[rule.field_name], b[rule.field_name]);
        if (diff !== 0) return rule.direction === "desc" ? -diff : diff;
      }
      return 0;
    });
  }, [records, searchQuery, compoundFilter, sortRules, groupByField]);

  // Handle cell edit. Carries version + whole row + optional batchId for undo.
  const handleUpdateCell = useCallback(
    (recordId: string, fieldName: string, value: unknown, batchId?: string) => {
      const current = stored.find((r) => r.id === recordId);
      if (!current) return;
      run(save(recordId, { ...current.data, [fieldName]: value }, batchId));
    },
    [stored, run, save]
  );

  // Required fields for new record creation
  const [newRecordOpen, setNewRecordOpen] = useState(false);
  const tableFields = shownTable?.fields ?? fields;
  const needed = requiredFields(tableFields);

  const storeNewRecord = useCallback(
    (values: Record<string, unknown>) => create({ _table_id: effectiveTableId, ...values }),
    [create, effectiveTableId]
  );

  const handleAddNewRecord = () => {
    if (needed.length > 0) {
      setNewRecordOpen(true);
      return;
    }
    run(storeNewRecord({}));
  };

  const handleInlineCreateRow = useCallback(
    async (data: Record<string, unknown>) => {
      const created = await storeNewRecord(data);
      if (onRecordCreated) onRecordCreated(flattenRecord(created));
    },
    [storeNewRecord, onRecordCreated]
  );

  const handleFormSubmit = (data: Record<string, unknown>) => {
    run(
      create({ _table_id: effectiveTableId, ...data }).then((rec) => {
        if (onRecordCreated) onRecordCreated(flattenRecord(rec));
      })
    );
  };

  const handleDuplicateFromDrawer = async (tableId: string, _recordId: string, recordData: Record<string, unknown>) => {
    const cleanCopy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(recordData)) {
      if (k !== "id" && !k.startsWith("_")) cleanCopy[k] = v;
    }
    if (tableId === effectiveTableId) {
      await storeNewRecord(cleanCopy);
    } else {
      await apiClient.createRecord(app.slug, { _table_id: tableId, ...cleanCopy }, { tableId });
    }
  };

  const handleDeleteFromDrawer = async (tableId: string, recordId: string) => {
    if (tableId === effectiveTableId) {
      await remove(recordId);
    } else {
      await apiClient.deleteRecord(app.slug, recordId, tableId);
    }
  };

  // Export records as CSV
  const handleExportCsv = () => {
    const headers = ["ID", ...fields.map((f) => f.label), "Status", "Date"];
    const rows = filteredRecords.map((r) => [
      r.id,
      ...fields.map((f) => `"${String(r[f.name] ?? "").replace(/"/g, '""')}"`),
      r.status ?? "",
      r.submission_date ?? "",
    ]);
    const csvContent =
      "data:text/csv;charset=utf-8," +
      [headers.join(","), ...rows.map((row) => row.join(","))].join("\n");
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `${app.slug}-${effectiveTableId}-export-${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Group header renderer for DataGrid when groupByField is active
  const groupHeaderRenderer = useMemo(() => {
    if (!groupByField) return undefined;
    const fieldLabel = fields.find((f) => f.name === groupByField)?.label ?? groupByField;
    const firstIndexByGroup = new Map<string, string>();
    const countsByGroup = new Map<string, number>();
    for (const r of filteredRecords) {
      const key = String(r[groupByField] ?? "(Empty)");
      if (!firstIndexByGroup.has(key)) firstIndexByGroup.set(key, r.id);
      countsByGroup.set(key, (countsByGroup.get(key) ?? 0) + 1);
    }
    const headerByRecordId = new Map<string, { label: string; count: number }>();
    for (const [groupKey, recId] of firstIndexByGroup.entries()) {
      headerByRecordId.set(recId, { label: groupKey, count: countsByGroup.get(groupKey) ?? 0 });
    }
    return (recordId: string) => {
      const info = headerByRecordId.get(recordId);
      if (!info) return null;
      return (
        <div className="px-4 py-2 bg-[var(--md-sys-color-secondary-container)]/50 text-[var(--md-sys-color-on-secondary-container)] text-xs font-semibold flex items-center gap-2 border-y border-[var(--md-sys-color-outline-variant)]/40">
          <span>{fieldLabel}: {info.label}</span>
          <span className="px-2 py-0.5 rounded-full bg-[var(--md-sys-color-surface-container-lowest)] text-[10px] font-mono">
            {info.count}
          </span>
        </div>
      );
    };
  }, [groupByField, fields, filteredRecords]);

  // Column Schema Header Menu rendered inside DataGrid column popover
  const renderSchemaHeaderMenu = useCallback(
    (field: FieldSpec, close: () => void) => {
      const fieldIdx = fields.findIndex((f) => f.name === field.name);
      const isLink = field.field_type === "Link" || field.field_type === "Relation";
      const isDerived = DERIVED_FIELD_TYPES.has(field.field_type);
      const typeChoices = CHANGEABLE_FIELD_TYPES.includes(field.field_type)
        ? CHANGEABLE_FIELD_TYPES
        : [field.field_type, ...CHANGEABLE_FIELD_TYPES];

      return (
        <div
          data-testid={`column-schema-menu-${field.name}`}
          className="border-t border-[var(--md-sys-color-outline-variant)]/40 mt-1 pt-2 px-3 pb-2 space-y-2.5 text-left font-normal"
        >
          {/* Rename Column */}
          <div className="space-y-1">
            <label
              htmlFor={`rename-col-${field.name}`}
              className="block text-[10px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)]"
            >
              Rename column
            </label>
            <div className="flex items-center gap-1">
              <input
                id={`rename-col-${field.name}`}
                type="text"
                data-testid={`header-rename-input-${field.name}`}
                aria-label={`Rename ${field.label}`}
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleRenameColumn(field, close);
                  }
                }}
                className="flex-1 min-w-0 px-2 py-1 text-xs rounded-lg border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface)] focus:outline-none focus:border-[var(--md-sys-color-primary)]"
              />
              <button
                type="button"
                data-testid={`header-rename-save-${field.name}`}
                onClick={() => handleRenameColumn(field, close)}
                className="px-2.5 py-1 rounded-lg bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)] text-xs font-semibold hover:brightness-95 cursor-pointer shrink-0"
              >
                Save
              </button>
            </div>
          </div>

          {/* Change Field Type */}
          <div className="space-y-1">
            <label
              htmlFor={`change-type-${field.name}`}
              className="block text-[10px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)]"
            >
              Field type
            </label>
            <select
              id={`change-type-${field.name}`}
              data-testid={`header-type-select-${field.name}`}
              aria-label={`Field type for ${field.label}`}
              value={field.field_type}
              onChange={(e) => handleChangeFieldType(field, e.target.value as FieldType, close)}
              className="w-full px-2 py-1 text-xs rounded-lg border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface)] cursor-pointer"
            >
              {typeChoices.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>

          {/* Configure Link / Derived Field */}
          {isLink && (
            <button
              type="button"
              data-testid={`header-configure-link-${field.name}`}
              onClick={() => {
                close();
                setEditingLinkField(field);
                setLinkedModalOpen(true);
              }}
              className="w-full text-left px-2.5 py-1.5 rounded-xl bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)] hover:brightness-95 text-xs font-semibold cursor-pointer transition-all"
            >
              Configure Link…
            </button>
          )}
          {isDerived && (
            <button
              type="button"
              data-testid={`header-configure-derived-${field.name}`}
              onClick={() => {
                close();
                setEditingDerivedField(field);
                setDerivedInitialKind(field.field_type as DerivedFieldKind);
                setDerivedModalOpen(true);
              }}
              className="w-full text-left px-2.5 py-1.5 rounded-xl bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] hover:brightness-95 text-xs font-semibold cursor-pointer transition-all"
            >
              Configure {field.field_type}…
            </button>
          )}

          {/* Insert Left / Right */}
          <div className="border-t border-[var(--md-sys-color-outline-variant)]/40 pt-1.5 space-y-0.5">
            <button
              type="button"
              data-testid={`header-insert-left-${field.name}`}
              onClick={() => {
                close();
                setInsertFieldAtIndex(Math.max(0, fieldIdx));
                setAddFieldOpen(true);
              }}
              className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-[var(--md-sys-state-hover)] text-xs cursor-pointer transition-colors"
            >
              Insert column left
            </button>
            <button
              type="button"
              data-testid={`header-insert-right-${field.name}`}
              onClick={() => {
                close();
                setInsertFieldAtIndex(fieldIdx >= 0 ? fieldIdx + 1 : fields.length);
                setAddFieldOpen(true);
              }}
              className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-[var(--md-sys-state-hover)] text-xs cursor-pointer transition-colors"
            >
              Insert column right
            </button>
          </div>

          {/* Delete Column */}
          <div className="border-t border-[var(--md-sys-color-outline-variant)]/40 pt-1.5">
            <button
              type="button"
              data-testid={`header-delete-column-${field.name}`}
              onClick={() => {
                close();
                setPendingDeleteField(field);
              }}
              className="w-full text-left px-2 py-1.5 rounded-lg text-[var(--md-sys-color-bad)] hover:bg-[var(--md-sys-color-bad-container)]/60 text-xs font-medium cursor-pointer transition-colors"
            >
              Delete column
            </button>
          </div>
        </div>
      );
    },
    [fields, renameDraft, handleRenameColumn, handleChangeFieldType]
  );

  // Kanban status columns
  const statusField = fields.find((f) => f.name === "status" || f.field_type === "Select");
  const kanbanStages =
    statusField?.select_options && statusField.select_options.length > 0
      ? statusField.select_options.map((o) =>
          typeof o === "string" ? { id: o, label: o, color: "neutral" as const } : o
        )
      : [
          { id: "Draft", label: "Draft", color: "neutral" as const },
          { id: "Under Review", label: "Under Review", color: "warn" as const },
          { id: "Approved", label: "Approved", color: "ok" as const },
          { id: "Action Required", label: "Action Required", color: "bad" as const },
        ];
  const kanbanStatuses = kanbanStages.map((s) => s.label);

  const effectiveViewer: RecordDetailDrawerProps["viewer"] =
    viewer ?? { eppn: "", role: canSeeActivity ? "owner" : "editor" };

  return (
    <div className="flex-1 flex flex-col h-full bg-[var(--md-sys-color-surface)] text-[var(--md-sys-color-on-surface)] overflow-hidden">
      {/* Nested Linked-Record Drill-In Drawer */}
      <RecordDrillInDrawer
        initialEntry={drillEntry}
        onClose={() => setDrillEntry(null)}
        appSlug={app.slug}
        activeWorkbookTableId={effectiveTableId}
        tables={tablesWithActiveRecords}
        activeTableRecords={records}
        onUpdateActiveTableField={(recId, fieldName, val) => handleUpdateCell(recId, fieldName, val)}
        onDuplicateRecord={handleDuplicateFromDrawer}
        onDeleteRecord={handleDeleteFromDrawer}
        onSwitchToTableTab={(targetTableId, targetRecordId) => {
          handleSelectTable(targetTableId);
          setDrillEntry(null);
          setFocusedRecordId(targetRecordId);
        }}
        viewer={effectiveViewer}
      />

      {/* Required-Fields New Record Drawer */}
      <NewRecordDrawer open={newRecordOpen} onClose={() => setNewRecordOpen(false)} fields={needed} onSubmit={storeNewRecord} />

      {/* Create Table Modal */}
      {canEditSchema && (
        <CreateTableModal
          isOpen={createTableOpen}
          onClose={() => setCreateTableOpen(false)}
          newTableName={newTableName}
          setNewTableName={setNewTableName}
          newTableIcon={newTableIcon}
          setNewTableIcon={setNewTableIcon}
          onAddNewTable={handleAddNewTable}
        />
      )}

      {/* Dynamic Field Creation & Relationship Builders */}
      {canEditSchema && (
        <>
          <AddFieldDrawer
            open={addFieldOpen}
            onClose={() => setAddFieldOpen(false)}
            existingNames={fields.map((f) => f.name)}
            onAdd={handleAddField}
            onPickLink={() => {
              setEditingLinkField(null);
              setLinkedModalOpen(true);
            }}
            onPickDerived={(kind) => {
              setEditingDerivedField(null);
              setDerivedInitialKind(kind);
              setDerivedModalOpen(true);
            }}
            hasLinkFields={activeLinkFields.length > 0}
            availableLinkFields={activeLinkFields}
            tables={tables}
            tableFields={fields}
          />

          <LinkedFieldModal
            isOpen={linkedModalOpen}
            onClose={() => {
              setLinkedModalOpen(false);
              setEditingLinkField(null);
            }}
            tables={tables.length > 0 ? tables : [effectiveActiveTable]}
            activeTableId={effectiveTableId}
            initialField={editingLinkField}
            onSave={handleSaveLinkedField}
            appSlug={app.slug}
          />

          <DerivedFieldModal
            open={derivedModalOpen}
            onClose={() => {
              setDerivedModalOpen(false);
              setEditingDerivedField(null);
            }}
            activeTable={effectiveActiveTable}
            tables={tablesWithActiveRecords}
            appSlug={app.slug}
            initialKind={derivedInitialKind}
            initialField={editingDerivedField}
            linkFields={activeLinkFields}
            sampleRecord={records[0]}
            onSave={handleSaveDerivedField}
            onCreateLinkField={() => {
              setEditingLinkField(null);
              setLinkedModalOpen(true);
            }}
          />

          {/* Delete Column Confirmation Modal using ConfirmAction */}
          <Drawer
            open={pendingDeleteField !== null}
            onClose={() => setPendingDeleteField(null)}
            title="Delete column"
            variant="modal"
            size="md"
            testId="delete-column-confirm"
          >
            {pendingDeleteField && (
              <ConfirmAction
                verb="Delete"
                target={pendingDeleteField.label}
                consequence={`Remove "${pendingDeleteField.label}" (${pendingDeleteField.name}) from ${effectiveActiveTable.name}. Existing views referencing this column will no longer display it.`}
                requireReason={false}
                audited={true}
                onConfirm={handleConfirmDeleteColumn}
              />
            )}
          </Drawer>
        </>
      )}

      {/* Import Wizard Modal */}
      <ImportWizard
        isOpen={importWizardOpen}
        onClose={() => setImportWizardOpen(false)}
        activeTable={effectiveActiveTable}
        tables={tables.length > 0 ? tables : undefined}
        appSlug={app.slug}
        onImportComplete={() => {
          void reload();
        }}
      />

      {/* Top Application Bar */}
      <header className="px-6 py-4 bg-[var(--md-sys-color-surface-container-lowest)] border-b border-[var(--md-sys-color-outline-variant)]/50 flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3.5 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] hover:bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)] text-xs font-medium cursor-pointer transition-colors shrink-0"
          >
            <span>←</span>
            <span>All Apps</span>
          </button>

          <div className="min-w-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-lg font-semibold tracking-tight text-[var(--md-sys-color-on-surface)] truncate">
                {localManifest.title || app.title}
              </h1>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]">
                {app.department}
              </span>
              <PresenceAvatars present={present} />
            </div>
            <div className="flex items-center gap-2.5 text-xs text-[var(--md-sys-color-on-surface-variant)] mt-0.5 flex-wrap">
              {app.customDomain && (
                <>
                  <span className="font-mono text-[11px] text-[var(--md-sys-color-primary)]">
                    🔗 {app.customDomain}
                  </span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              <span>
                {filteredRecords.length} records · {fields.length} schema fields
              </span>
            </div>
          </div>
        </div>

        {/* Right Top Actions */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            data-testid="workspace-import-btn"
            onClick={() => setImportWizardOpen(true)}
            className="m3-btn-tonal !py-1.5 !px-3.5 !text-xs cursor-pointer"
          >
            Import
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] hover:bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)] text-xs font-medium cursor-pointer transition-colors"
          >
            📥 Export CSV
          </button>

          {canSeeActivity && (
            <button
              type="button"
              aria-pressed={showActivity}
              onClick={() => setShowActivity((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium cursor-pointer transition-colors ${
                showActivity
                  ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]"
                  : "border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] hover:bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)]"
              }`}
            >
              Activity
            </button>
          )}

          <button
            type="button"
            onClick={onOpenStudio}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] hover:brightness-95 text-xs font-medium cursor-pointer transition-all"
          >
            🛠️ Configure in Studio
          </button>

          <button
            type="button"
            onClick={handleAddNewRecord}
            className="m3-btn-filled !py-1.5 !px-4 !text-xs cursor-pointer"
          >
            + Add Record
          </button>
        </div>
      </header>

      {/* Workbook Multi-Table Tab Bar */}
      {tables.length > 0 && (
        <WorkbookTableBar
          tables={tables}
          activeTableId={effectiveTableId}
          onSelectTable={handleSelectTable}
          activeRecordCount={filteredRecords.length}
          canEditSchema={canEditSchema}
          onAddTable={() => setCreateTableOpen(true)}
        />
      )}

      {/* Views Navigation Toolbar */}
      <div className="px-6 py-3 bg-[var(--md-sys-color-surface)] border-b border-[var(--md-sys-color-outline-variant)]/40 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
        {/* View Mode Segmented Pills */}
        <div className="flex items-center gap-1 max-w-full overflow-x-auto bg-[var(--md-sys-color-surface-container-low)] p-1 rounded-full border border-[var(--md-sys-color-outline-variant)]/40">
          <button
            type="button"
            onClick={() => setViewMode("grid")}
            className={`shrink-0 whitespace-nowrap px-3.5 py-1.5 rounded-full font-medium cursor-pointer transition-colors flex items-center gap-1.5 ${
              viewMode === "grid"
                ? "m3-pill-active"
                : "text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70"
            }`}
          >
            <span>▦</span>
            <span>Grid View</span>
          </button>

          <button
            type="button"
            onClick={() => setViewMode("kanban")}
            className={`shrink-0 whitespace-nowrap px-3.5 py-1.5 rounded-full font-medium cursor-pointer transition-colors flex items-center gap-1.5 ${
              viewMode === "kanban"
                ? "m3-pill-active"
                : "text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70"
            }`}
          >
            <span>☷</span>
            <span>Kanban Board</span>
          </button>

          <button
            type="button"
            onClick={() => setViewMode("calendar")}
            className={`shrink-0 whitespace-nowrap px-3.5 py-1.5 rounded-full font-medium cursor-pointer transition-colors flex items-center gap-1.5 ${
              viewMode === "calendar"
                ? "m3-pill-active"
                : "text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70"
            }`}
          >
            <span>📅</span>
            <span>Calendar View</span>
          </button>

          <button
            type="button"
            onClick={() => setViewMode("gallery")}
            className={`shrink-0 whitespace-nowrap px-3.5 py-1.5 rounded-full font-medium cursor-pointer transition-colors flex items-center gap-1.5 ${
              viewMode === "gallery"
                ? "m3-pill-active"
                : "text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70"
            }`}
          >
            <span>🪟</span>
            <span>Gallery</span>
          </button>

          <button
            type="button"
            onClick={() => setViewMode("form")}
            className={`shrink-0 whitespace-nowrap px-3.5 py-1.5 rounded-full font-medium cursor-pointer transition-colors flex items-center gap-1.5 ${
              viewMode === "form"
                ? "m3-pill-active"
                : "text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70"
            }`}
          >
            <span>📝</span>
            <span>Intake Form</span>
          </button>
        </div>

        {/* Search and Hidden-Column Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          {hiddenColumns.length > 0 && (
            <button
              type="button"
              data-testid="restore-hidden-columns-btn"
              onClick={() => handleViewChange({ hidden_columns: [] })}
              className="px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)] hover:brightness-95 cursor-pointer transition-all"
            >
              Show {hiddenColumns.length} hidden {hiddenColumns.length === 1 ? "column" : "columns"}
            </button>
          )}
          <div className="relative">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter records in view..."
              className="w-60 px-4 py-1.5 text-xs rounded-full bg-[var(--md-sys-color-surface-container-high)] border border-transparent text-[var(--md-sys-color-on-surface)] placeholder-[var(--md-sys-color-on-surface-variant)] focus:outline-none focus:border-[var(--md-sys-color-primary)] focus:bg-[var(--md-sys-color-surface-container-lowest)] transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear view filter"
                onClick={() => setSearchQuery("")}
                className="absolute right-3 top-1.5 text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)] cursor-pointer"
              >
                ✕
              </button>
            )}
          </div>
        </div>
      </div>

      {canSeeActivity && showActivity && (
        <section
          aria-label="App activity"
          className="mx-4 md:mx-6 mt-4 rounded-2xl bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/50 p-4"
        >
          <AppActivity appSlug={app.slug} fields={fields} />
        </section>
      )}

      {/* Pending Governed Schema Proposal Banner (HTTP 202) */}
      {proposalNotice && (
        <div className="mx-4 md:mx-6 mt-4" data-testid="schema-proposal-banner">
          <Banner kind="warning" label="Pending approval">
            <div className="flex items-center justify-between gap-3">
              <span>{proposalNotice}</span>
              <button
                type="button"
                onClick={() => setProposalNotice(null)}
                className="font-semibold underline cursor-pointer shrink-0"
              >
                Dismiss
              </button>
            </div>
          </Banner>
        </div>
      )}

      {/* Schema Error State */}
      {schemaError !== null && (
        <div className="mx-4 md:mx-6 mt-4 space-y-1" data-testid="schema-error-banner">
          <ErrorState error={schemaError} />
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setSchemaError(null)}
              className="text-xs font-medium text-[var(--md-sys-color-on-surface-variant)] underline cursor-pointer"
            >
              Dismiss error
            </button>
          </div>
        </div>
      )}

      {/* What the server said about the rows */}
      {loading && (
        <div className="px-4 md:px-6 py-2 text-xs text-[var(--md-sys-color-on-surface-variant)]">
          Loading records…
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="mx-4 md:mx-6 mt-4 flex items-center justify-between gap-3 rounded-2xl border border-[var(--md-sys-color-bad)]/30 bg-[var(--md-sys-color-bad-container)] px-4 py-2.5 text-xs text-[var(--md-sys-color-on-bad-container)]"
        >
          <span>The records could not be loaded. {error}</span>
          <button type="button" onClick={() => void reload()} className="font-semibold underline cursor-pointer">
            Retry
          </button>
        </div>
      )}

      {/* What other people changed while this view was open (real-time phase 2) */}
      {outsideChanges > 0 && (
        <div className="mx-4 md:mx-6 mt-4">
          <Banner kind="info" label="Changes elsewhere">
            <span>{outsideChanges === 1 ? "1 record changed." : `${outsideChanges} records changed.`} </span>
            <button type="button" onClick={() => void refresh()} className="font-semibold underline cursor-pointer">
              Refresh
            </button>
          </Banner>
        </div>
      )}
      {liveNotice && <Toast tone="success" message={liveNotice} onClose={clearLiveNotice} />}
      {schemaToast && <Toast tone="success" message={schemaToast} onClose={() => setSchemaToast(null)} />}
      {(notice || actionError) && (
        <div
          role="status"
          className="mx-4 md:mx-6 mt-4 flex items-center justify-between gap-3 rounded-2xl border border-[var(--md-sys-color-warn)]/30 bg-[var(--md-sys-color-warn-container)] px-4 py-2.5 text-xs text-[var(--md-sys-color-on-warn-container)]"
        >
          <span>{notice || actionError}</span>
          <button
            type="button"
            onClick={() => {
              clearNotice();
              setActionError(null);
            }}
            className="font-semibold underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Viewport Container */}
      <div className="flex-1 overflow-auto p-5 md:p-6 space-y-4">
        {/* VIEW 1: REACTIVE SPREADSHEET GRID */}
        {viewMode === "grid" && (
          <>
            <DataShapingToolbar
              activeTable={effectiveActiveTable}
              compoundFilter={compoundFilter}
              setCompoundFilter={setCompoundFilter}
              isFilterPopoverOpen={isFilterPopoverOpen}
              setIsFilterPopoverOpen={setIsFilterPopoverOpen}
              handleUpdateFilterClause={handleUpdateFilterClause}
              handleRemoveFilterClause={handleRemoveFilterClause}
              handleAddFilterClause={handleAddFilterClause}
              sortRules={sortRules}
              setSortRules={setSortRulesFromToolbar}
              isSortPopoverOpen={isSortPopoverOpen}
              setIsSortPopoverOpen={setIsSortPopoverOpen}
              handleUpdateSortRule={handleUpdateSortRule}
              handleRemoveSortRule={handleRemoveSortRule}
              handleAddSortRule={handleAddSortRule}
              groupByField={groupByField}
              setGroupByField={(nextField) => handleViewChange({ group_by_field: nextField ?? undefined })}
              rowDensity={rowDensity}
              setRowDensity={(d) => handleViewChange({ row_density: d })}
              tableSearchFilter={searchQuery}
              setTableSearchFilter={setSearchQuery}
              onOpenCsvModal={() => setImportWizardOpen(true)}
              onExportCsv={handleExportCsv}
            />

            <div className="bg-[var(--md-sys-color-surface-container-lowest)] rounded-2xl border border-[var(--md-sys-color-outline-variant)]/50 shadow-[var(--md-sys-elevation-1)] flex flex-col overflow-hidden">
              <DataGrid
                fields={fields}
                records={filteredRecords}
                tables={tablesWithActiveRecords}
                table={effectiveActiveTable}
                tableName={effectiveActiveTable.name}
                appSlug={app.slug}
                rowDensity={rowDensity}
                sort_rules={sortRules}
                hidden_columns={hiddenColumns}
                frozen_through={activeViewChrome.frozen_through}
                column_order={activeViewChrome.column_order}
                column_widths={activeViewChrome.column_widths}
                column_summary={activeViewChrome.column_summary}
                onViewChange={handleViewChange}
                headerMenu={activeHeaderMenu}
                onHeaderMenuChange={handleHeaderMenuChange}
                renderHeaderMenu={canEditSchema ? renderSchemaHeaderMenu : undefined}
                trailingHeader={
                  canEditSchema ? (
                    <th
                      scope="col"
                      className="py-2 px-2.5 text-center w-12 whitespace-nowrap bg-[var(--md-sys-color-surface-container-low)] border-l border-[var(--md-sys-color-outline-variant)]/40"
                    >
                      <button
                        type="button"
                        data-testid="grid-add-column-btn"
                        aria-label="Add column"
                        title="Add column"
                        onClick={() => {
                          setInsertFieldAtIndex(null);
                          setAddFieldOpen(true);
                        }}
                        className="w-7 h-7 inline-flex items-center justify-center rounded-full bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] hover:brightness-95 text-sm font-bold cursor-pointer transition-all"
                      >
                        +
                      </button>
                    </th>
                  ) : undefined
                }
                groupHeader={groupHeaderRenderer}
                onPatch={handleUpdateCell}
                onBatchPatch={(patches, batchId) => saveBatch(patches, batchId)}
                onUndoBatch={(batchId) => undoBatch(batchId)}
                onInlineCreateRow={handleInlineCreateRow}
                onHeaderFilter={handleHeaderFilter}
                onOpenLinkedRecord={(targetTableId, recordId, targetAppSlug) =>
                  setDrillEntry({ tableId: targetTableId, recordId, appSlug: targetAppSlug })
                }
                updatedByOthers={updatedByOthers}
                changedUnderEdit={changedUnderEdit}
                onEditingChange={setEditing}
                onOpenRecord={(recordId) =>
                  setDrillEntry({ tableId: effectiveTableId, recordId })
                }
              />

              {/* Quick Add Row (opens NewRecordDrawer when table has required fields) */}
              <div className="px-4 py-3 border-t border-[var(--md-sys-color-outline-variant)]/40 bg-[var(--md-sys-color-surface-container-low)]/60">
                <button
                  type="button"
                  onClick={handleAddNewRecord}
                  className="m3-btn-text !py-1 !px-3 !text-xs cursor-pointer"
                >
                  <span>+ Click to add a new record</span>
                </button>
              </div>
            </div>
          </>
        )}

        {/* VIEW 2: KANBAN BOARD */}
        {viewMode === "kanban" && (
          <div className="flex gap-4 overflow-x-auto pb-4 items-start">
            {kanbanStatuses.map((statusCol) => {
              const colRecords = filteredRecords.filter((r) => (r.status || "Draft") === statusCol);

              return (
                <div
                  key={statusCol}
                  className="w-76 shrink-0 bg-[var(--md-sys-color-surface-container-low)] rounded-2xl border border-[var(--md-sys-color-outline-variant)]/40 flex flex-col max-h-[75vh]"
                >
                  {/* Column Header */}
                  <div className="px-4 py-3 border-b border-[var(--md-sys-color-outline-variant)]/40 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-xs text-[var(--md-sys-color-on-surface)]">
                        {statusCol}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-[var(--md-sys-color-surface-container-highest)] text-[var(--md-sys-color-on-surface-variant)] font-semibold">
                        {colRecords.length}
                      </span>
                    </div>
                  </div>

                  {/* Cards List */}
                  <div className="p-2.5 space-y-2.5 overflow-y-auto flex-1">
                    {colRecords.map((r) => (
                      <div
                        key={r.id}
                        data-updated={updatedByOthers.has(r.id) ? "true" : undefined}
                        onClick={() => setDrillEntry({ tableId: effectiveTableId, recordId: r.id })}
                        className={`bg-[var(--md-sys-color-surface-container-lowest)] border rounded-2xl p-3.5 space-y-2.5 hover:border-[var(--md-sys-color-primary)]/60 hover:shadow-[var(--md-sys-elevation-1)] transition-all cursor-pointer ${
                          updatedByOthers.has(r.id)
                            ? "border-[var(--md-sys-color-warn)]"
                            : "border-[var(--md-sys-color-outline-variant)]/50"
                        }`}
                      >
                        {updatedByOthers.has(r.id) && <span className="sr-only">Updated by someone else</span>}
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-[10px] text-[var(--md-sys-color-on-surface-variant)]">{r.id}</span>
                          <span className="font-mono text-[10px] text-[var(--md-sys-color-on-surface-variant)]">
                            {String(r.submission_date || "")}
                          </span>
                        </div>

                        <div className="font-semibold text-xs text-[var(--md-sys-color-on-surface)]">
                          {String(r[fields[0]?.name] || "Untitled Record")}
                        </div>

                        {/* Additional fields */}
                        <div className="space-y-1 text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                          {fields.slice(1, 3).map((f) => (
                            <div key={f.name} className="flex justify-between items-center gap-2">
                              <span className="text-[var(--md-sys-color-on-surface-variant)]">{f.label}:</span>
                              <span className="font-medium text-[var(--md-sys-color-on-surface)] truncate max-w-[140px]">
                                {String(r[f.name] ?? "—")}
                              </span>
                            </div>
                          ))}
                        </div>

                        {/* Move stage selector */}
                        <div className="pt-2 border-t border-[var(--md-sys-color-outline-variant)]/30 flex items-center justify-between text-[10px]">
                          <span className="text-[var(--md-sys-color-on-surface-variant)]">Move:</span>
                          <div className="flex gap-1">
                            {kanbanStatuses
                              .filter((s) => s !== statusCol)
                              .slice(0, 2)
                              .map((targetStatus) => (
                                <button
                                  key={targetStatus}
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleUpdateCell(r.id, "status", targetStatus);
                                  }}
                                  className="px-2 py-0.5 rounded-full bg-[var(--md-sys-color-surface-container-low)] hover:bg-[var(--md-sys-color-primary-container)] hover:text-[var(--md-sys-color-on-primary-container)] text-[var(--md-sys-color-on-surface-variant)] font-medium cursor-pointer transition-colors"
                                >
                                  → {targetStatus}
                                </button>
                              ))}
                          </div>
                        </div>
                      </div>
                    ))}

                    {colRecords.length === 0 && (
                      <div className="p-4 text-center text-[var(--md-sys-color-on-surface-variant)] text-xs border border-dashed border-[var(--md-sys-color-outline-variant)]/60 rounded-xl">
                        No records in this stage
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* VIEW 3: CALENDAR VIEW */}
        {viewMode === "calendar" && (
          <div className="bg-[var(--md-sys-color-surface-container-lowest)] rounded-2xl border border-[var(--md-sys-color-outline-variant)]/50 p-6 shadow-[var(--md-sys-elevation-1)] space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-sm text-[var(--md-sys-color-on-surface)]">
                October 2026 Scheduled Events &amp; Submissions
              </h3>
              <span className="text-xs text-[var(--md-sys-color-on-surface-variant)] font-mono">Sovereign Date Lattice</span>
            </div>

            {/* Calendar Grid (October 2026) */}
            <div className="grid grid-cols-7 gap-2">
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => (
                <div
                  key={day}
                  className="text-center font-semibold text-xs text-[var(--md-sys-color-on-surface-variant)] py-1.5 border-b border-[var(--md-sys-color-outline-variant)]/40"
                >
                  {day}
                </div>
              ))}

              {[null, null, null, null, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31].map(
                (dayNum, idx) => {
                  if (dayNum === null) {
                    return (
                      <div
                        key={`empty-${idx}`}
                        className="min-h-[90px] p-2 bg-[var(--md-sys-color-surface-container-low)]/40 rounded-xl border border-transparent"
                      />
                    );
                  }

                  const dateStr = `2026-10-${String(dayNum).padStart(2, "0")}`;
                  const dayRecords = filteredRecords.filter(
                    (r) => (r.submission_date || "2026-10-04") === dateStr
                  );

                  return (
                    <div
                      key={`day-${dayNum}`}
                      className="min-h-[90px] p-2.5 bg-[var(--md-sys-color-surface-container-low)]/60 rounded-xl border border-[var(--md-sys-color-outline-variant)]/40 flex flex-col justify-between"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-[var(--md-sys-color-on-surface)]">
                          {dayNum}
                        </span>
                        {dayRecords.length > 0 && (
                          <span className="w-1.5 h-1.5 rounded-full bg-[var(--md-sys-color-primary)]" />
                        )}
                      </div>

                      <div className="space-y-1 my-1">
                        {dayRecords.map((r) => (
                          <div
                            key={r.id}
                            data-updated={updatedByOthers.has(r.id) ? "true" : undefined}
                            onClick={() => setDrillEntry({ tableId: effectiveTableId, recordId: r.id })}
                            className={`px-2 py-0.5 rounded-full bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] text-[10px] font-semibold truncate cursor-pointer ${
                              updatedByOthers.has(r.id) ? "ring-2 ring-[var(--md-sys-color-warn)]" : ""
                            }`}
                            title={String(r[fields[0]?.name] || r.id)}
                          >
                            {updatedByOthers.has(r.id) && <span className="sr-only">Updated by someone else</span>}
                            {String(r[fields[0]?.name] || r.id)}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                }
              )}
            </div>
          </div>
        )}

        {/* VIEW 4: GALLERY CARDS */}
        {viewMode === "gallery" && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredRecords.map((r) => (
              <div
                key={r.id}
                data-updated={updatedByOthers.has(r.id) ? "true" : undefined}
                onClick={() => setDrillEntry({ tableId: effectiveTableId, recordId: r.id })}
                className={`bg-[var(--md-sys-color-surface-container-lowest)] rounded-2xl border p-5 shadow-[var(--md-sys-elevation-1)] space-y-3 hover:border-[var(--md-sys-color-primary)]/60 transition-all cursor-pointer ${
                  updatedByOthers.has(r.id)
                    ? "border-[var(--md-sys-color-warn)]"
                    : "border-[var(--md-sys-color-outline-variant)]/50"
                }`}
              >
                {updatedByOthers.has(r.id) && <span className="sr-only">Updated by someone else</span>}
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-medium text-[var(--md-sys-color-on-surface-variant)]">{r.id}</span>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-semibold ${
                      r.status === "Approved"
                        ? "bg-[var(--md-sys-color-ok-container)] text-[var(--md-sys-color-on-ok-container)]"
                        : "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]"
                    }`}
                  >
                    {String(r.status || "Draft")}
                  </span>
                </div>

                <h3 className="font-semibold text-sm text-[var(--md-sys-color-on-surface)]">
                  {String(r[fields[0]?.name] || "Untitled Record")}
                </h3>

                <div className="space-y-1.5 text-xs text-[var(--md-sys-color-on-surface-variant)] pt-2.5 border-t border-[var(--md-sys-color-outline-variant)]/30">
                  {fields.slice(1).map((f) => (
                    <div key={f.name} className="flex justify-between items-center text-xs gap-2">
                      <span className="text-[var(--md-sys-color-on-surface-variant)]">{f.label}:</span>
                      <span className="font-medium text-[var(--md-sys-color-on-surface)] truncate max-w-[160px]">
                        {String(r[f.name] ?? "—")}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* VIEW 5: INTAKE FORM */}
        {viewMode === "form" && (
          <div className="max-w-2xl mx-auto">
            <ManifestRenderer manifest={localManifest} fields={fields} onSubmitRecord={handleFormSubmit} />
          </div>
        )}
      </div>
    </div>
  );
};
