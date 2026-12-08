import React, { useState, useMemo } from "react";
import { ManifestRenderer } from "./ManifestRenderer";
import { RegisteredApp } from "./types";
import { DataGrid } from "./DataGrid";
import { useAppRecords } from "./useAppRecords";
import { Banner } from "./ui/Banner";
import { Toast } from "./ui/Toast";
import { AppActivity } from "./RecordHistory";
import { PresenceAvatars } from "./ui/PresenceAvatars";
import { RecordHistory } from "./RecordHistory";
import { Drawer } from "./ui/Drawer";
import { NewRecordDrawer, requiredFields } from "./NewRecordDrawer";

interface Props {
  app: RegisteredApp;
  onBack: () => void;
  onOpenStudio: () => void;
  onRecordCreated?: (record: Record<string, unknown>) => void;
  /** Owners and admins see the app's activity feed. */
  canSeeActivity?: boolean;
}

type TabularViewMode = "grid" | "kanban" | "calendar" | "gallery" | "form";

interface TabularRecord {
  id: string;
  [key: string]: unknown;
}

export const MultiViewWorkspace: React.FC<Props> = ({
  app,
  onBack,
  onOpenStudio,
  onRecordCreated,
  canSeeActivity = false,
}) => {
  const [viewMode, setViewMode] = useState<TabularViewMode>("grid");
  const [showActivity, setShowActivity] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [openedId, setOpenedId] = useState<string | null>(null);

  // The stored rows of this app. Nothing is seeded or generated: the grid shows what the server holds.
  const {
    records: stored, loading, error, notice, clearNotice, reload, create, save,
    updatedByOthers, outsideChanges, refresh, liveNotice, clearLiveNotice, changedUnderEdit, setEditing, present,
  } = useAppRecords(app.slug);
  const [actionError, setActionError] = useState<string | null>(null);
  const tableId = app.manifest.views[0]?.table_id ?? app.manifest.tables?.[0]?.id ?? "";

  const records: TabularRecord[] = useMemo(
    () => stored.map((r) => ({ id: r.id, ...Object.fromEntries(Object.entries(r.data).filter(([k]) => k !== "_table_id")) })),
    [stored]
  );

  const run = (work: Promise<unknown>) => {
    setActionError(null);
    work.catch((e: unknown) => setActionError(e instanceof Error ? e.message : "That change could not be saved."));
  };

  // With no saved view, the grid shows the fields of the table it is showing.
  const shownTable = app.manifest.tables?.find((t) => t.id === tableId) ?? app.manifest.tables?.[0];
  const fields = app.manifest.views[0]?.fields ?? shownTable?.fields ?? [];

  // Filtered records based on search query
  const filteredRecords = useMemo(() => {
    if (!searchQuery.trim()) return records;
    const q = searchQuery.toLowerCase();
    return records.filter((r) =>
      Object.values(r).some((v) => String(v).toLowerCase().includes(q))
    );
  }, [records, searchQuery]);

  // Handle cell edit. The save carries the version that was read, and the whole row, so nothing else changes.
  const handleUpdateCell = (recordId: string, fieldName: string, value: unknown) => {
    const current = stored.find((r) => r.id === recordId);
    if (!current) return;
    run(save(recordId, { ...current.data, [fieldName]: value }));
  };

  // The fields a new record cannot be stored without. The table's own list is the full one.
  const [newRecordOpen, setNewRecordOpen] = useState(false);
  const tableFields = shownTable?.fields ?? fields;
  const needed = requiredFields(tableFields);

  const storeNewRecord = (values: Record<string, unknown>) => create({ _table_id: tableId, ...values });

  // A table with required fields asks for them first. Without any, the record is stored directly.
  const handleAddNewRecord = () => {
    if (needed.length > 0) {
      setNewRecordOpen(true);
      return;
    }
    run(storeNewRecord({}));
  };

  // Handle Form View submission
  const handleFormSubmit = (data: Record<string, unknown>) => {
    run(
      create({ _table_id: tableId, ...data }).then((rec) => {
        if (onRecordCreated) onRecordCreated({ id: rec.id, ...Object.fromEntries(Object.entries(rec.data).filter(([k]) => k !== "_table_id")) });
      })
    );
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
    link.setAttribute("download", `${app.slug}-export-${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Kanban status columns
  const statusField = fields.find((f) => f.name === "status" || f.field_type === "Select");
  const kanbanStages = (statusField?.select_options && statusField.select_options.length > 0)
    ? statusField.select_options.map((o) => typeof o === "string" ? { id: o, label: o, color: "neutral" as const } : o)
    : [
        { id: "Draft", label: "Draft", color: "neutral" as const },
        { id: "Under Review", label: "Under Review", color: "warn" as const },
        { id: "Approved", label: "Approved", color: "ok" as const },
        { id: "Action Required", label: "Action Required", color: "bad" as const },
      ];
  const kanbanStatuses = kanbanStages.map((s) => s.label);

  return (
    <div className="flex-1 flex flex-col h-full bg-[var(--md-sys-color-surface)] text-[var(--md-sys-color-on-surface)] overflow-hidden">
      <Drawer
        open={openedId !== null}
        onClose={() => setOpenedId(null)}
        title={`Record ${String(records.find((r) => r.id === openedId)?.[fields[0]?.name] || openedId || "")}`}
        testId="record-drawer"
      >
        {openedId && (
          <section
            aria-label="Record history"
            className="space-y-3 rounded-2xl bg-[var(--md-sys-color-surface-container-low)] p-4 border border-[var(--md-sys-color-outline-variant)]/40"
          >
            <h3 className="text-sm font-semibold text-[var(--md-sys-color-on-surface)]">History</h3>
            <RecordHistory appSlug={app.slug} recordId={openedId} fields={fields} canRestore={false} />
          </section>
        )}
      </Drawer>
      <NewRecordDrawer open={newRecordOpen} onClose={() => setNewRecordOpen(false)} fields={needed} onSubmit={storeNewRecord} />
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
                {app.title}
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

        {/* Search and Filters */}
        <div className="flex items-center gap-2">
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
      {(notice || actionError) && (
        <div
          role="status"
          className="mx-4 md:mx-6 mt-4 flex items-center justify-between gap-3 rounded-2xl border border-[var(--md-sys-color-warn)]/30 bg-[var(--md-sys-color-warn-container)] px-4 py-2.5 text-xs text-[var(--md-sys-color-on-warn-container)]"
        >
          <span>{notice || actionError}</span>
          <button type="button" onClick={() => { clearNotice(); setActionError(null); }} className="font-semibold underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* Main Viewport Container */}
      <div className="flex-1 overflow-auto p-5 md:p-6">
        {/* VIEW 1: REACTIVE SPREADSHEET GRID */}
        {viewMode === "grid" && (
          <div className="bg-[var(--md-sys-color-surface-container-lowest)] rounded-2xl border border-[var(--md-sys-color-outline-variant)]/50 shadow-[var(--md-sys-elevation-1)] flex flex-col overflow-hidden">
            <DataGrid
              fields={fields}
              records={filteredRecords}
              tables={app.manifest.tables}
              appSlug={app.slug}
              rowDensity={app.manifest.views[0]?.row_density}
              onPatch={handleUpdateCell}
              updatedByOthers={updatedByOthers}
              changedUnderEdit={changedUnderEdit}
              onEditingChange={setEditing}
              onOpenRecord={setOpenedId}
            />

            {/* Quick Add Row */}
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
        )}

        {/* VIEW 2: KANBAN BOARD */}
        {viewMode === "kanban" && (
          <div className="flex gap-4 overflow-x-auto pb-4 items-start">
            {kanbanStatuses.map((statusCol) => {
              const colRecords = filteredRecords.filter(
                (r) => (r.status || "Draft") === statusCol
              );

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

              {/* 31 Days of October 2026 (starting on Thursday) */}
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
                            className={`px-2 py-0.5 rounded-full bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] text-[10px] font-semibold truncate ${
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
                className={`bg-[var(--md-sys-color-surface-container-lowest)] rounded-2xl border p-5 shadow-[var(--md-sys-elevation-1)] space-y-3 hover:border-[var(--md-sys-color-primary)]/60 transition-all ${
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
            <ManifestRenderer manifest={app.manifest} fields={fields} onSubmitRecord={handleFormSubmit} />
          </div>
        )}
      </div>
    </div>
  );
};
