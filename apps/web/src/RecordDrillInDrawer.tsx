import React, { useCallback, useEffect, useMemo, useState } from "react";
import { apiClient, type AppRecord } from "./api";
import { RecordDetailDrawer, type RecordDetailDrawerProps } from "./RecordDetailDrawer";
import type { AppTable, FieldSpec } from "./types";
import { Banner, ErrorState, Skeleton } from "./ui";

export interface DrillInEntry {
  tableId: string;
  recordId: string;
  appSlug?: string;
  label?: string;
}

export interface RecordDrillInDrawerProps {
  /** Root record that opens the drawer; null closes the drawer. */
  initialEntry: DrillInEntry | null;
  onClose: () => void;
  appSlug: string;
  /** Currently active table tab in the workbook. */
  activeWorkbookTableId: string;
  /** All tables in the current app. */
  tables: AppTable[];
  /** Live records loaded for the currently active workbook table. */
  activeTableRecords: Record<string, unknown>[];
  /** Persists a field edit on a record belonging to the active workbook table. */
  onUpdateActiveTableField: (recordId: string, fieldName: string, value: unknown) => Promise<void> | void;
  onDuplicateRecord?: (tableId: string, recordId: string, recordData: Record<string, unknown>) => Promise<void> | void;
  onDeleteRecord?: (tableId: string, recordId: string) => Promise<void> | void;
  /** Switches the workbook's active table tab to another table of the same app and focuses the record. */
  onSwitchToTableTab?: (tableId: string, recordId: string) => void;
  /** Optional viewer context for RecordDetailDrawer tabs (History, Comments, Disclosures). */
  viewer?: RecordDetailDrawerProps["viewer"];
}

interface CachedRecord {
  record: Record<string, unknown>;
  rawData: Record<string, unknown>;
  version: number;
}

function cacheKey(slug: string, tableId: string, recordId: string): string {
  return `${slug}::${tableId}::${recordId}`;
}

function flattenStoredRecord(rec: AppRecord): Record<string, unknown> {
  const clean: Record<string, unknown> = { id: rec.id };
  for (const [k, v] of Object.entries(rec.data ?? {})) {
    if (k !== "_table_id") clean[k] = v;
  }
  return clean;
}

function displayLabelFor(
  table: AppTable | undefined,
  record: Record<string, unknown> | undefined,
  fallbackId: string,
  explicitLabel?: string
): string {
  if (record) {
    const primaryKey = table?.primary_field || table?.fields?.[0]?.name || "name";
    const candidate = record[primaryKey] ?? record.name ?? record.title;
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate;
    if (typeof candidate === "number") return String(candidate);
  }
  return explicitLabel || fallbackId;
}

function syntheticTableFor(tableId: string, record: Record<string, unknown>): AppTable {
  const fields: FieldSpec[] = Object.keys(record)
    .filter((k) => k !== "id" && !k.startsWith("_"))
    .map((k) => ({
      name: k,
      label: k.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
      field_type: "Text",
      required: false,
      ferpa_sensitive: false,
    }));
  return {
    id: tableId,
    name: tableId,
    slug: tableId,
    primary_field: fields[0]?.name,
    fields,
    records: [record],
  };
}

/**
 * Nested drill-in record drawer wrapping RecordDetailDrawer with a live breadcrumb stack,
 * on-demand cross-table / cross-app record fetching, and one-click table tab switching.
 */
export const RecordDrillInDrawer: React.FC<RecordDrillInDrawerProps> = ({
  initialEntry,
  onClose,
  appSlug,
  activeWorkbookTableId,
  tables,
  activeTableRecords,
  onUpdateActiveTableField,
  onDuplicateRecord,
  onDeleteRecord,
  onSwitchToTableTab,
  viewer,
}) => {
  const [stack, setStack] = useState<DrillInEntry[]>([]);
  const [fetchedCache, setFetchedCache] = useState<Record<string, CachedRecord>>({});
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<unknown>(null);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [retryToken, setRetryToken] = useState(0);

  const rootTableId = initialEntry?.tableId ?? null;
  const rootRecordId = initialEntry?.recordId ?? null;
  const rootAppSlug = initialEntry?.appSlug;
  const rootLabel = initialEntry?.label;

  useEffect(() => {
    if (!rootTableId || !rootRecordId) {
      setStack([]);
      setFetchError(null);
      setSaveError(null);
      return;
    }
    setStack([{ tableId: rootTableId, recordId: rootRecordId, appSlug: rootAppSlug, label: rootLabel }]);
    setFetchError(null);
    setSaveError(null);
  }, [rootTableId, rootRecordId, rootAppSlug, rootLabel]);

  const current = stack.length > 0 ? stack[stack.length - 1] : null;
  const currentAppSlug = current?.appSlug || appSlug;
  const isSameApp = current ? currentAppSlug === appSlug : true;
  const isActiveWorkbookTable = Boolean(current && isSameApp && current.tableId === activeWorkbookTableId);

  const currentCacheKey = current ? cacheKey(currentAppSlug, current.tableId, current.recordId) : null;
  const activeTableMatch = useMemo(() => {
    if (!current || !isActiveWorkbookTable) return undefined;
    return activeTableRecords.find((r) => String(r.id) === current.recordId);
  }, [current, isActiveWorkbookTable, activeTableRecords]);

  const cachedMatch = currentCacheKey ? fetchedCache[currentCacheKey] : undefined;
  const resolvedRecord = activeTableMatch ?? cachedMatch?.record;

  // Fetch target records via apiClient.getRecord whenever drilling into another table or uncached record.
  useEffect(() => {
    if (!current) return;
    if (activeTableMatch) {
      setLoading(false);
      setFetchError(null);
      return;
    }
    const key = cacheKey(currentAppSlug, current.tableId, current.recordId);
    if (fetchedCache[key] && retryToken === 0) {
      setLoading(false);
      setFetchError(null);
      return;
    }

    let live = true;
    setLoading(true);
    setFetchError(null);
    apiClient
      .getRecord(currentAppSlug, current.recordId, current.tableId)
      .then((rec) => {
        if (!live) return;
        const flat = flattenStoredRecord(rec);
        setFetchedCache((prev) => ({
          ...prev,
          [key]: { record: flat, rawData: rec.data ?? {}, version: rec.version },
        }));
        setLoading(false);
      })
      .catch((err) => {
        if (!live) return;
        setFetchError(err);
        setLoading(false);
      });

    return () => {
      live = false;
    };
  }, [current?.tableId, current?.recordId, currentAppSlug, activeTableMatch, retryToken]);

  // Escape closes drawer (or steps back if user wants close behavior consistent with Drawer).
  useEffect(() => {
    if (!current) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [current, onClose]);

  const pushStack = useCallback(
    (nextTableId: string, nextRecordId: string, nextAppSlug?: string) => {
      setSaveError(null);
      setFetchError(null);
      setRetryToken(0);
      setStack((prev) => {
        const top = prev[prev.length - 1];
        if (
          top &&
          top.tableId === nextTableId &&
          top.recordId === nextRecordId &&
          (top.appSlug || appSlug) === (nextAppSlug || appSlug)
        ) {
          return prev;
        }
        return [...prev, { tableId: nextTableId, recordId: nextRecordId, appSlug: nextAppSlug }];
      });
    },
    [appSlug]
  );

  const jumpToIndex = useCallback((idx: number) => {
    setSaveError(null);
    setFetchError(null);
    setRetryToken(0);
    setStack((prev) => prev.slice(0, idx + 1));
  }, []);

  const hydratedTables = useMemo<AppTable[]>(() => {
    const byTable = new Map<string, Record<string, unknown>[]>();
    for (const [key, entry] of Object.entries(fetchedCache)) {
      const [slugPart, tblId] = key.split("::");
      if (slugPart !== appSlug) continue;
      const list = byTable.get(tblId) ?? [];
      list.push(entry.record);
      byTable.set(tblId, list);
    }

    return tables.map((t) => {
      const merged = new Map<string, Record<string, unknown>>();
      for (const r of t.records ?? []) {
        if (r?.id !== undefined) merged.set(String(r.id), r);
      }
      if (t.id === activeWorkbookTableId) {
        for (const r of activeTableRecords) {
          if (r?.id !== undefined) merged.set(String(r.id), r);
        }
      }
      for (const r of byTable.get(t.id) ?? []) {
        if (r?.id !== undefined) merged.set(String(r.id), r);
      }
      return { ...t, records: Array.from(merged.values()) };
    });
  }, [tables, activeWorkbookTableId, activeTableRecords, fetchedCache, appSlug]);

  if (!current) return null;

  const targetSameAppTable = isSameApp ? hydratedTables.find((t) => t.id === current.tableId) : undefined;
  const canSwitchToTableTab = Boolean(
    isSameApp && current.tableId !== activeWorkbookTableId && targetSameAppTable && onSwitchToTableTab
  );

  const resolveBreadcrumbMeta = (entry: DrillInEntry) => {
    const slug = entry.appSlug || appSlug;
    const tbl = slug === appSlug ? hydratedTables.find((t) => t.id === entry.tableId) : undefined;
    const rec =
      (slug === appSlug && entry.tableId === activeWorkbookTableId
        ? activeTableRecords.find((r) => String(r.id) === entry.recordId)
        : undefined) ??
      fetchedCache[cacheKey(slug, entry.tableId, entry.recordId)]?.record ??
      tbl?.records?.find((r) => String(r.id) === entry.recordId);
    const tableName = tbl?.name ?? entry.tableId;
    const recordName = displayLabelFor(tbl, rec, entry.recordId, entry.label);
    return { tableName, recordName };
  };

  const showBanner = stack.length > 1 || canSwitchToTableTab || saveError !== null;

  const headerBanner = showBanner ? (
    <div className="px-6 py-2.5 bg-[var(--md-sys-color-surface-container)] border-b border-[var(--md-sys-color-outline-variant)]/50 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {stack.length > 1 ? (
          <nav
            aria-label="Drill-in breadcrumb"
            data-testid="drill-in-breadcrumbs"
            className="flex flex-wrap items-center gap-1.5 text-xs min-w-0"
          >
            {stack.map((entry, idx) => {
              const { tableName, recordName } = resolveBreadcrumbMeta(entry);
              const isCurrent = idx === stack.length - 1;
              return (
                <React.Fragment key={`${entry.appSlug ?? appSlug}-${entry.tableId}-${entry.recordId}-${idx}`}>
                  {idx > 0 && (
                    <span aria-hidden="true" className="text-[var(--md-sys-color-on-surface-variant)] font-semibold">
                      →
                    </span>
                  )}
                  {isCurrent ? (
                    <span
                      aria-current="page"
                      data-testid={`drill-breadcrumb-${idx}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] font-semibold"
                    >
                      <span>{tableName} › {recordName}</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-testid={`drill-breadcrumb-${idx}`}
                      onClick={() => jumpToIndex(idx)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/60 text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-secondary-container)] hover:text-[var(--md-sys-color-on-secondary-container)] font-medium cursor-pointer transition-colors"
                    >
                      <span>{tableName} › {recordName}</span>
                    </button>
                  )}
                </React.Fragment>
              );
            })}
          </nav>
        ) : (
          <span className="text-xs font-medium text-[var(--md-sys-color-on-surface-variant)]">
            Viewing linked record in <strong className="text-[var(--md-sys-color-on-surface)]">{targetSameAppTable?.name ?? current.tableId}</strong>
          </span>
        )}

        {canSwitchToTableTab && targetSameAppTable && onSwitchToTableTab && (
          <button
            type="button"
            data-testid="drill-switch-table-btn"
            onClick={() => {
              onSwitchToTableTab(targetSameAppTable.id, current.recordId);
            }}
            className="m3-btn-tonal !py-1 !px-3 !text-xs shrink-0 cursor-pointer"
          >
            Open in {targetSameAppTable.name} tab
          </button>
        )}
      </div>

      {saveError !== null && (
        <Banner kind="error">
          {saveError instanceof Error ? saveError.message : "Could not save record update."}
        </Banner>
      )}
    </div>
  ) : undefined;

  // Loading or error state while fetching a cross-table / cross-app record.
  if (loading || fetchError !== null || !resolvedRecord) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Record details"
        data-testid={loading ? "record-drill-in-loading" : "record-drill-in-error"}
        className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--md-sys-color-scrim)] backdrop-blur-xs p-4"
      >
        <div className="bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)] border border-[var(--md-sys-color-outline-variant)]/50 rounded-3xl shadow-[var(--md-sys-elevation-3)] max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden">
          {headerBanner}
          <div className="px-6 py-4 border-b border-[var(--md-sys-color-outline-variant)]/40 flex items-center justify-between bg-[var(--md-sys-color-surface-container-low)]">
            <div className="flex items-center gap-2">
              <span className="text-xs font-mono px-2.5 py-0.5 rounded-full bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold">
                {current.recordId}
              </span>
              <span className="text-xs text-[var(--md-sys-color-on-surface-variant)]">
                in {targetSameAppTable?.name ?? current.tableId}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {stack.length > 1 && (
                <button
                  type="button"
                  onClick={() => jumpToIndex(stack.length - 2)}
                  className="m3-btn-outlined !py-1 !px-3 !text-xs cursor-pointer"
                >
                  Back
                </button>
              )}
              <button
                type="button"
                data-testid="detail-close-btn"
                aria-label="Close record drawer"
                onClick={onClose}
                className="w-8 h-8 rounded-full text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)] hover:bg-[var(--md-sys-color-surface-container-high)] flex items-center justify-center font-bold cursor-pointer transition-colors"
              >
                ✕
              </button>
            </div>
          </div>
          <div className="p-6 space-y-4">
            {fetchError !== null ? (
              <ErrorState
                error={fetchError}
                onRetry={() => setRetryToken((n) => n + 1)}
              />
            ) : (
              <Skeleton rows={5} />
            )}
          </div>
        </div>
      </div>
    );
  }

  const activeTableForDrawer: AppTable = targetSameAppTable
    ? {
        ...targetSameAppTable,
        records: (targetSameAppTable.records ?? []).some((r) => String(r.id) === current.recordId)
          ? targetSameAppTable.records
          : [...(targetSameAppTable.records ?? []), resolvedRecord],
      }
    : syntheticTableFor(current.tableId, resolvedRecord);

  const handleUpdateField = async (recordId: string, fieldName: string, value: unknown) => {
    setSaveError(null);
    if (isActiveWorkbookTable) {
      try {
        await Promise.resolve(onUpdateActiveTableField(recordId, fieldName, value));
      } catch (err) {
        setSaveError(err);
      }
      return;
    }

    const key = cacheKey(currentAppSlug, current.tableId, recordId);
    const existing = fetchedCache[key];
    if (!existing) return;
    try {
      const nextRaw = { ...existing.rawData, [fieldName]: value };
      const saved = await apiClient.updateRecord(
        currentAppSlug,
        recordId,
        existing.version,
        nextRaw,
        { tableId: current.tableId }
      );
      setFetchedCache((prev) => ({
        ...prev,
        [key]: { record: flattenStoredRecord(saved), rawData: saved.data ?? nextRaw, version: saved.version },
      }));
    } catch (err) {
      setSaveError(err);
    }
  };

  return (
    <RecordDetailDrawer
      key={`${currentAppSlug}:${current.tableId}:${current.recordId}`}
      selectedRecordId={current.recordId}
      onClose={onClose}
      activeTable={activeTableForDrawer}
      tables={hydratedTables}
      appSlug={currentAppSlug}
      setTables={() => {}}
      onUpdateRecordField={handleUpdateField}
      onDuplicateRecord={(recId) => {
        if (onDuplicateRecord) {
          void Promise.resolve(onDuplicateRecord(current.tableId, recId, resolvedRecord)).catch((err) =>
            setSaveError(err)
          );
        }
      }}
      onDeleteRecord={(recId) => {
        if (onDeleteRecord) {
          void Promise.resolve(onDeleteRecord(current.tableId, recId))
            .then(() => {
              if (stack.length > 1) jumpToIndex(stack.length - 2);
              else onClose();
            })
            .catch((err) => setSaveError(err));
        }
      }}
      onOpenRecord={(nextTableId, nextRecordId, nextAppSlug) =>
        pushStack(nextTableId, nextRecordId, nextAppSlug ?? (isSameApp ? undefined : currentAppSlug))
      }
      viewer={viewer}
      headerBanner={headerBanner}
      showInlineHistory
    />
  );
};
