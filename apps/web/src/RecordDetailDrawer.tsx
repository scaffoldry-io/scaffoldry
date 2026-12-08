import { DurationEditor } from "./DurationEditor";
import { formatDateTime, parseDateTimeInput, getUserTimezone } from "./utils/durationDatetime";
import React from "react";
import { AppTable } from "./types";
import { LongTextEditor } from "./LongTextEditor";
import { AttachmentField, type AttachedFile } from "./ui/Attachments";
import { computeFieldValue, getFieldTypeIcon } from "./computedFields";
import { LinkedRecords } from "./LinkedRecords";
import { apiClient, type DisclosureEntry } from "./api";
import { dataGovernanceApi, errorMessageOf } from "./dataGovernanceApi";
import { RecordHistory } from "./RecordHistory";
import { RecordComments } from "./RecordComments";
import { RecordButtons } from "./RecordButtons";
import { Tabs, EmptyState, ErrorState, Skeleton } from "./ui";

export interface RecordDetailDrawerProps {
  selectedRecordId: string | null;
  onClose: () => void;
  activeTable: AppTable;
  tables: AppTable[];
  /** The app the records belong to. Attachments need it to upload and download. */
  appSlug?: string;
  setTables: React.Dispatch<React.SetStateAction<AppTable[]>>;
  onUpdateRecordField: (recordId: string, fieldName: string, value: any) => void | Promise<unknown>;
  onDuplicateRecord: (recordId: string) => void;
  onDeleteRecord: (recordId: string) => void;
  /** Opens another record's drawer, from a linked records section. */
  onOpenRecord?: (tableId: string, recordId: string, targetAppSlug?: string) => void;
  /** Who is looking. It decides which tabs show and what they offer. Without it, the drawer shows Details only. */
  viewer?: { eppn: string; role: "owner" | "admin" | "editor" | "commenter" | "viewer"; compliance?: boolean };
  /** Optional banner rendered at the top of the drawer frame (e.g. nested drill-in breadcrumb bar). */
  headerBanner?: React.ReactNode;
  /** When true, also shows the RecordHistory section directly inside the Details view. */
  showInlineHistory?: boolean;
}

export const RecordDetailDrawer: React.FC<RecordDetailDrawerProps> = ({
  selectedRecordId,
  onClose,
  activeTable,
  tables,
  appSlug,
  setTables,
  onUpdateRecordField,
  onDuplicateRecord,
  onDeleteRecord,
  onOpenRecord,
  viewer,
  headerBanner,
  showInlineHistory = false,
}) => {
  if (!selectedRecordId) return null;
  const activeDetailRecord = (activeTable.records || []).find(
    (r) => r.id === selectedRecordId
  );
  const [editingFields, setEditingFields] = React.useState<Record<string, boolean>>({});
  const [tab, setTab] = React.useState("details");
  // Only a Platform Admin or compliance is told about a hold. Anyone else gets nothing back, and sees nothing.
  const [holdMarker, setHoldMarker] = React.useState<string | null>(null);
  const [tagDraft, setTagDraft] = React.useState("");
  const [tagBusy, setTagBusy] = React.useState(false);
  const [tagError, setTagError] = React.useState<unknown>(null);
  const [localTags, setLocalTags] = React.useState<string[]>(() =>
    Array.isArray(activeDetailRecord?._tags)
      ? activeDetailRecord._tags.filter((t: unknown): t is string => typeof t === "string")
      : []
  );
  React.useEffect(() => {
    setLocalTags(
      Array.isArray(activeDetailRecord?._tags)
        ? activeDetailRecord._tags.filter((t: unknown): t is string => typeof t === "string")
        : []
    );
    setTagDraft("");
    setTagError(null);
  }, [selectedRecordId, activeDetailRecord?._tags]);
  React.useEffect(() => {
    let live = true;
    setHoldMarker(null);
    if (appSlug && selectedRecordId) {
      void apiClient.getRecordHold(appSlug, selectedRecordId).then((h) => {
        if (live && h?.held && h.marker) setHoldMarker(h.marker);
      });
    }
    return () => {
      live = false;
    };
  }, [appSlug, selectedRecordId]);
  if (!activeDetailRecord) return null;

  const canEditTags = !viewer || ["owner", "admin", "editor"].includes(viewer.role) || Boolean(viewer.compliance);

  const persistTags = async (nextTags: string[]) => {
    setTagBusy(true);
    setTagError(null);
    try {
      const normalized = [...new Set(nextTags.map((t) => t.trim()).filter(Boolean))].sort();
      if (appSlug) {
        const saved = await dataGovernanceApi.saveRecordTags(appSlug, activeDetailRecord.id, normalized);
        setLocalTags(saved);
        await Promise.resolve(onUpdateRecordField(activeDetailRecord.id, "_tags", saved));
      } else {
        await Promise.resolve(onUpdateRecordField(activeDetailRecord.id, "_tags", normalized));
        setLocalTags(normalized);
      }
    } catch (err) {
      setTagError(err);
    } finally {
      setTagBusy(false);
    }
  };

  const handleAddTag = async () => {
    const clean = tagDraft.trim();
    if (!clean || tagBusy) return;
    if (localTags.includes(clean)) {
      setTagDraft("");
      return;
    }
    await persistTags([...localTags, clean]);
    setTagDraft("");
  };

  const handleRemoveTag = async (tag: string) => {
    if (tagBusy) return;
    await persistTags(localTags.filter((t) => t !== tag));
  };

  const relatedTables = tables.filter((t) => t.id !== activeTable.id);
  const reverseLinks = relatedTables
    .map((tbl) => {
      const relField = tbl.fields.find(
        (f) =>
          (f.field_type === "Relation" && f.target_table_id === activeTable.id) ||
          f.name === `${activeTable.slug.replace(/s$/, "")}_id` ||
          (f.name.endsWith("_id") && activeTable.slug.includes(f.name.replace(/_id$/, "")))
      );
      if (!relField) return null;
      const linkedRecords = (tbl.records || []).filter(
        (r) => String(r[relField.name]) === String(activeDetailRecord.id)
      );
      return { table: tbl, relField, linkedRecords };
    })
    .filter(Boolean) as {
    table: AppTable;
    relField: any;
    linkedRecords: Record<string, any>[];
  }[];

  return (
    <div
      data-testid="record-detail-drawer"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--md-sys-color-scrim)] backdrop-blur-xs p-4"
    >
      <div className="bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)] border border-[var(--md-sys-color-outline-variant)]/50 rounded-3xl shadow-[var(--md-sys-elevation-3)] max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden">
        {headerBanner}
        {/* DRAWER HEADER */}
        <div className="px-6 py-5 border-b border-[var(--md-sys-color-outline-variant)]/40 flex items-center justify-between bg-[var(--md-sys-color-surface-container-low)]">
          <div className="space-y-1.5 flex-1 mr-4">
            <div className="flex items-center gap-2">
              <span
                className="text-xs font-mono px-2.5 py-0.5 rounded-full bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                data-testid="detail-record-id-badge"
              >
                {activeDetailRecord.id}
              </span>
              <span className="text-xs text-[var(--md-sys-color-on-surface-variant)] font-medium">
                in {activeTable.name}
              </span>
            </div>
            <input
              type="text"
              data-testid="detail-primary-title-input"
              value={String(activeDetailRecord[activeTable.primary_field || "name"] || "")}
              onChange={(e) =>
                onUpdateRecordField(
                  activeDetailRecord.id,
                  activeTable.primary_field || "name",
                  e.target.value
                )
              }
              className="text-lg font-semibold text-[var(--md-sys-color-on-surface)] bg-transparent border-b border-transparent hover:border-[var(--md-sys-color-outline-variant)] focus:border-[var(--md-sys-color-primary)] focus:outline-none w-full py-0.5 transition-colors"
              placeholder="Untitled Record"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="detail-duplicate-btn"
              onClick={() => onDuplicateRecord(activeDetailRecord.id)}
              className="px-3 py-1.5 text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)] rounded-full border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] hover:bg-[var(--md-sys-color-surface-container-high)]/70 cursor-pointer text-xs font-medium transition-colors"
              title="Duplicate"
            >
              ⧉ Duplicate
            </button>
            <button
              type="button"
              data-testid="detail-delete-btn"
              onClick={() => onDeleteRecord(activeDetailRecord.id)}
              className="px-3 py-1.5 text-[var(--md-sys-color-bad)] hover:bg-[var(--md-sys-color-bad-container)]/60 rounded-full border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] cursor-pointer text-xs font-medium transition-colors"
              title="Delete"
            >
              🗑 Delete
            </button>
            <button
              type="button"
              data-testid="detail-close-btn"
              onClick={onClose}
              className="w-8 h-8 rounded-full text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)] hover:bg-[var(--md-sys-color-surface-container-high)] flex items-center justify-center font-bold cursor-pointer transition-colors"
            >
              ✕
            </button>
          </div>
        </div>

        {viewer && appSlug && (
          <div className="px-6 pt-3 bg-[var(--md-sys-color-surface-container-lowest)]">
            <Tabs
              ariaLabel="Record"
              selectedId={tab}
              onSelect={setTab}
              tabs={[
                { id: "details", label: "Details" },
                { id: "history", label: "History" },
                { id: "comments", label: "Comments" },
                ...(viewer.role === "owner" || viewer.role === "admin" || viewer.compliance ? [{ id: "disclosures", label: "Disclosures" }] : []),
              ]}
            />
          </div>
        )}

        {/* DRAWER CONTENT */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1 bg-[var(--md-sys-color-surface)]">
          {holdMarker && (
            <p
              role="status"
              className="text-xs font-semibold text-[var(--md-sys-color-on-warn-container)] bg-[var(--md-sys-color-warn-container)] border border-[var(--md-sys-color-warn)]/30 rounded-2xl px-3.5 py-2"
            >
              {holdMarker}
            </p>
          )}
          {viewer && appSlug && tab === "history" && (
            <div className="rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/40 p-4">
              <RecordHistory appSlug={appSlug} recordId={activeDetailRecord.id} fields={activeTable.fields} canRestore={["owner", "admin", "editor"].includes(viewer.role)} />
            </div>
          )}
          {viewer && appSlug && tab === "comments" && (
            <div className="rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/40 p-4">
              <RecordComments appSlug={appSlug} recordId={activeDetailRecord.id} viewerEppn={viewer.eppn} role={viewer.role} />
            </div>
          )}
          {viewer && appSlug && tab === "disclosures" && (
            <div className="rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/40 p-4">
              <RecordDisclosures appSlug={appSlug} recordId={activeDetailRecord.id} />
            </div>
          )}
          {tab === "details" && (
          <>
          {appSlug && activeTable.fields.some((f) => f.field_type === "Button") && <RecordButtons appSlug={appSlug} recordId={activeDetailRecord.id} />}
          {/* FIELDS SECTION */}
          <div className="rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/40 p-5 space-y-4">
            <h4 className="text-xs font-semibold text-[var(--md-sys-color-on-surface-variant)] uppercase tracking-wider">
              Record Properties
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {activeTable.fields.map((field) => {
                // A link field is shown in the linked records section below. A button stores nothing and is shown above.
                if (field.field_type === "Link" || field.field_type === "Button") return null;
                // An attachment field draws its own frame, so a field the person may not read leaves no trace.
                if (field.field_type === "Attachment") {
                  return appSlug ? (
                    <AttachmentField
                      key={field.name}
                      appSlug={appSlug}
                      recordId={activeDetailRecord.id}
                      fieldName={field.name}
                      label={field.label}
                      value={Array.isArray(activeDetailRecord[field.name]) ? (activeDetailRecord[field.name] as AttachedFile[]) : []}
                      onChange={(next) => onUpdateRecordField(activeDetailRecord.id, field.name, next)}
                    />
                  ) : null;
                }
                const isComputed = [
                  "Formula",
                  "Lookup",
                  "Count",
                  "Rollup",
                ].includes(field.field_type);
                const computedVal = isComputed
                  ? computeFieldValue(field, activeDetailRecord, tables)
                  : activeDetailRecord[field.name];

                return (
                  <div
                    key={field.name}
                    className={`p-3.5 rounded-2xl border border-[var(--md-sys-color-outline-variant)]/40 bg-[var(--md-sys-color-surface-container-lowest)] space-y-2 ${field.field_type === "LongText" ? "md:col-span-2" : ""}`}
                  >
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-medium text-[var(--md-sys-color-on-surface)] flex items-center gap-1.5">
                        <span className="text-[var(--md-sys-color-on-surface-variant)] font-mono text-[11px]">
                          {getFieldTypeIcon(field.field_type)}
                        </span>
                        <span>{field.label}</span>
                      </label>
                      {isComputed && (
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold">
                          Calculated
                        </span>
                      )}
                    </div>

                    {isComputed ? (
                      <div
                        data-testid={`detail-computed-${field.name}`}
                        className="px-3 py-2 rounded-xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/40 font-mono text-xs text-[var(--md-sys-color-on-surface)]"
                      >
                        {typeof computedVal === "number"
                          ? computedVal.toLocaleString()
                          : String(computedVal ?? "")}
                      </div>
                    ) : field.field_type === "LongText" ? (
                      <LongTextEditor
                        id={`detail-input-${field.name}`}
                        label={field.label}
                        value={String(activeDetailRecord[field.name] ?? "")}
                        onChange={(val) =>
                          onUpdateRecordField(
                            activeDetailRecord.id,
                            field.name,
                            val
                          )
                        }
                        isEditing={editingFields[field.name] ?? false}
                        onToggleEdit={() =>
                          setEditingFields((prev) => ({
                            ...prev,
                            [field.name]: !prev[field.name],
                          }))
                        }
                      />
                    ) : field.field_type === "Duration" ? (
                      <DurationEditor
                        id={`detail-input-${field.name}`}
                        label={field.label}
                        value={
                          typeof activeDetailRecord[field.name] === "number"
                            ? (activeDetailRecord[field.name] as number)
                            : null
                        }
                        format={field.duration_format || "h:mm"}
                        onChange={(val) =>
                          onUpdateRecordField(
                            activeDetailRecord.id,
                            field.name,
                            val
                          )
                        }
                      />
                    ) : field.field_type === "DateTime" ? (
                      <div className="space-y-1">
                        <input
                          type="datetime-local"
                          data-testid={`detail-input-${field.name}`}
                          defaultValue={
                            activeDetailRecord[field.name]
                              ? formatDateTime(String(activeDetailRecord[field.name])).replace(" ", "T").slice(0, 16)
                              : ""
                          }
                          onBlur={(e) => {
                            const val = e.target.value;
                            if (!val) {
                              onUpdateRecordField(activeDetailRecord.id, field.name, null);
                            } else {
                              const utcInstant = parseDateTimeInput(val);
                              if (utcInstant) {
                                onUpdateRecordField(activeDetailRecord.id, field.name, utcInstant);
                              }
                            }
                          }}
                          className="w-full px-3 py-2 rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)]/50 text-xs text-[var(--md-sys-color-on-surface)] focus:outline-none focus:border-[var(--md-sys-color-primary)]"
                        />
                        <div className="flex justify-between items-center text-[10px] text-[var(--md-sys-color-on-surface-variant)]">
                          <span>Stored as UTC instant</span>
                          <span className="font-mono">{getUserTimezone()}</span>
                        </div>
                      </div>
                    ) : field.field_type === "Checkbox" ? (
                      <div className="pt-1">
                        <input
                          type="checkbox"
                          data-testid={`detail-input-${field.name}`}
                          checked={Boolean(activeDetailRecord[field.name])}
                          onChange={(e) =>
                            onUpdateRecordField(
                              activeDetailRecord.id,
                              field.name,
                              e.target.checked
                            )
                          }
                          className="rounded accent-[var(--md-sys-color-primary)] h-4 w-4 cursor-pointer"
                        />
                      </div>
                    ) : field.field_type === "Select" ? (
                      <select
                        data-testid={`detail-input-${field.name}`}
                        value={String(activeDetailRecord[field.name] || "")}
                        onChange={(e) =>
                          onUpdateRecordField(
                            activeDetailRecord.id,
                            field.name,
                            e.target.value
                          )
                        }
                        className="w-full px-3 py-2 rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)]/50 text-xs text-[var(--md-sys-color-on-surface)] focus:outline-none focus:border-[var(--md-sys-color-primary)]"
                      >
                        {(field.select_options || [
                          "Under Review",
                          "Approved",
                          "Funded",
                          "Rejected",
                        ]).map((rawOpt) => {
                          const opt = typeof rawOpt === "string" ? { id: rawOpt, label: rawOpt } : rawOpt;
                          return (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          );
                        })}
                      </select>
                    ) : field.field_type === "Rating" ? (
                      <div className="flex items-center gap-1 pt-1">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <button
                            key={star}
                            type="button"
                            data-testid={`detail-rating-${field.name}-${star}`}
                            onClick={() =>
                              onUpdateRecordField(
                                activeDetailRecord.id,
                                field.name,
                                star
                              )
                            }
                            className={`text-base cursor-pointer ${
                              star <= Number(activeDetailRecord[field.name] || 0)
                                ? "text-amber-500"
                                : "text-[var(--md-sys-color-outline-variant)]"
                            }`}
                          >
                            ★
                          </button>
                        ))}
                      </div>
                    ) : (
                      <input
                        type={
                          field.field_type === "Number" ||
                          field.field_type === "Currency"
                            ? "number"
                            : "text"
                        }
                        data-testid={`detail-input-${field.name}`}
                        value={activeDetailRecord[field.name] ?? ""}
                        onChange={(e) => {
                          const v =
                            field.field_type === "Number" ||
                            field.field_type === "Currency"
                              ? Number(e.target.value)
                              : e.target.value;
                          onUpdateRecordField(
                            activeDetailRecord.id,
                            field.name,
                            v
                          );
                        }}
                        className="w-full px-3 py-2 rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)]/50 text-xs text-[var(--md-sys-color-on-surface)] focus:outline-none focus:border-[var(--md-sys-color-primary)] font-sans"
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* ROW SENSITIVITY TAGS (_tags) */}
          <section
            aria-label="Row sensitivity tags"
            data-testid="record-tags-section"
            className="rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/40 p-5 space-y-3"
          >
            <h4 className="text-xs font-semibold text-[var(--md-sys-color-on-surface-variant)] uppercase tracking-wider">
              Row sensitivity tags
            </h4>
            {localTags.length === 0 ? (
              <p className="text-xs text-[var(--md-sys-color-on-surface-variant)]">
                No row tags set. Dataset floor labels still apply automatically.
              </p>
            ) : (
              <ul className="flex flex-wrap gap-2" aria-label="Current row tags">
                {localTags.map((tag) => (
                  <li
                    key={tag}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--md-sys-color-warn-container)] px-3 py-1 text-xs font-medium text-[var(--md-sys-color-on-warn-container)]"
                  >
                    <span>{tag}</span>
                    {canEditTags && (
                      <button
                        type="button"
                        disabled={tagBusy}
                        aria-label={`Remove tag ${tag}`}
                        onClick={() => void handleRemoveTag(tag)}
                        className="ml-0.5 rounded-full px-1 hover:bg-[var(--md-sys-state-hover)] disabled:opacity-50 cursor-pointer"
                      >
                        ×
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {canEditTags && (
              <div className="flex flex-wrap items-end gap-2.5 pt-1">
                <div>
                  <label
                    htmlFor="record-tag-input"
                    className="block text-xs font-medium text-[var(--md-sys-color-on-surface-variant)]"
                  >
                    Add sensitivity tag
                  </label>
                  <input
                    id="record-tag-input"
                    type="text"
                    value={tagDraft}
                    disabled={tagBusy}
                    onChange={(e) => setTagDraft(e.target.value)}
                    placeholder="Category ID (e.g. ferpa)"
                    className="mt-1 rounded-full border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] px-3.5 py-1.5 text-xs text-[var(--md-sys-color-on-surface)] focus:outline-none focus:border-[var(--md-sys-color-primary)]"
                  />
                </div>
                <button
                  type="button"
                  disabled={tagBusy || !tagDraft.trim()}
                  onClick={() => void handleAddTag()}
                  className="m3-btn-tonal !py-1.5 !px-3.5 !text-xs cursor-pointer"
                >
                  Add tag
                </button>
              </div>
            )}

            {tagError !== null && <ErrorState error={tagError} message={errorMessageOf(tagError)} />}
          </section>

          {/* LINKED RECORDS: every link field of this table, mirror fields included */}
          {activeTable.fields.some((f) => f.field_type === "Link") && (
            <section
              aria-label="Linked records"
              className="rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/40 p-5 space-y-4"
            >
              <h4 className="text-xs font-semibold text-[var(--md-sys-color-on-surface-variant)] uppercase tracking-wider">
                Linked records
              </h4>
              {activeTable.fields
                .filter((f) => f.field_type === "Link")
                .map((field) => (
                  <LinkedRecords
                    key={field.name}
                    field={field}
                    target={tables.find((t) => t.id === field.link_target_table)}
                    value={activeDetailRecord[field.name]}
                    onChange={(next) => onUpdateRecordField(activeDetailRecord.id, field.name, next)}
                    onOpen={onOpenRecord}
                  />
                ))}
            </section>
          )}

          {/* REVERSE RELATIONAL SUB-TABLES */}
          <div
            data-testid="reverse-relation-section"
            className="rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/40 p-5 space-y-4"
          >
            <h4 className="text-xs font-semibold text-[var(--md-sys-color-on-surface-variant)] uppercase tracking-wider">
              Reverse Relational Sub-Tables
            </h4>

            {reverseLinks.length === 0 ? (
              <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] italic">
                No other tables currently reference {activeTable.name}.
              </p>
            ) : (
              <div className="space-y-4">
                {reverseLinks.map(({ table: relTable, relField, linkedRecords }) => (
                  <div
                    key={relTable.id}
                    className="border border-[var(--md-sys-color-outline-variant)]/40 rounded-2xl p-4 bg-[var(--md-sys-color-surface-container-lowest)] space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <span>{relTable.icon || "📑"}</span>
                        <span className="font-semibold text-xs text-[var(--md-sys-color-on-surface)]">
                          Linked {relTable.name}
                        </span>
                        <span className="text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)] font-semibold">
                          {linkedRecords.length} records
                        </span>
                      </div>
                      <button
                        type="button"
                        data-testid={`add-linked-${relTable.id}-btn`}
                        onClick={() => {
                          const newRelId = `REC-${Date.now().toString().slice(-4)}`;
                          const relPrimary = relTable.primary_field || "name";
                          const curPrimary = activeTable.primary_field || "name";
                          const newRelRec: Record<string, any> = {
                            id: newRelId,
                            [relField.name]: activeDetailRecord.id,
                            [relPrimary]: `New ${relTable.name} for ${
                              activeDetailRecord[curPrimary] || "Record"
                            }`,
                          };
                          setTables((prev) =>
                            prev.map((t) =>
                              t.id === relTable.id
                                ? {
                                    ...t,
                                    records: [...(t.records || []), newRelRec],
                                  }
                                : t
                            )
                          );
                        }}
                        className="m3-btn-text !py-1 !px-2.5 !text-xs cursor-pointer"
                      >
                        + Add Linked {relTable.name}
                      </button>
                    </div>

                    {linkedRecords.length === 0 ? (
                      <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] italic">
                        No linked records yet.
                      </p>
                    ) : (
                      <div className="overflow-x-auto border border-[var(--md-sys-color-outline-variant)]/40 rounded-xl">
                        <table className="w-full text-left text-xs">
                          <thead>
                            <tr className="bg-[var(--md-sys-color-surface-container-low)] font-mono text-[10px] text-[var(--md-sys-color-on-surface-variant)]">
                              {relTable.fields
                                .filter((f) => f.name !== relField.name)
                                .slice(0, 4)
                                .map((f) => (
                                  <th key={f.name} className="py-2 px-3">
                                    {f.label}
                                  </th>
                                ))}
                              {onOpenRecord && <th className="py-2 px-3 text-right">Action</th>}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--md-sys-color-outline-variant)]/30">
                            {linkedRecords.map((lr) => (
                              <tr key={lr.id} className="hover:bg-[var(--md-sys-state-hover)] transition-colors">
                                {relTable.fields
                                  .filter((f) => f.name !== relField.name)
                                  .slice(0, 4)
                                  .map((f) => (
                                    <td
                                      key={f.name}
                                      className="py-2 px-3 text-[var(--md-sys-color-on-surface)]"
                                    >
                                      {f.field_type === "Currency" ||
                                      f.name.includes("amount")
                                        ? `$${Number(lr[f.name] || 0).toLocaleString()}`
                                        : String(lr[f.name] ?? "")}
                                    </td>
                                  ))}
                                {onOpenRecord && (
                                  <td className="py-2 px-3 text-right">
                                    <button
                                      type="button"
                                      onClick={() => onOpenRecord(relTable.id, String(lr.id))}
                                      className="underline text-[var(--md-sys-color-primary)] cursor-pointer"
                                    >
                                      Open
                                    </button>
                                  </td>
                                )}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {showInlineHistory && appSlug && (
            <section
              aria-label="Record history"
              className="space-y-3 rounded-2xl bg-[var(--md-sys-color-surface-container-low)] p-5 border border-[var(--md-sys-color-outline-variant)]/40"
            >
              <h4 className="text-xs font-semibold text-[var(--md-sys-color-on-surface-variant)] uppercase tracking-wider">
                History
              </h4>
              <RecordHistory
                appSlug={appSlug}
                recordId={activeDetailRecord.id}
                fields={activeTable.fields}
                canRestore={Boolean(viewer && ["owner", "admin", "editor"].includes(viewer.role))}
              />
            </section>
          )}
          </>
          )}
        </div>
      </div>
    </div>
  );
};

const DISCLOSURE_VERBS: Record<string, string> = { export: "Exported", download: "Downloaded", agent: "Read by an agent", api: "Read through the API", share: "Shared" };

function dayMonth(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? at : `${d.getUTCDate()} ${d.toLocaleString("en-GB", { month: "long", timeZone: "UTC" })}`;
}

/** `Exported 340 records including Student ID, by Dr. Rivera, 3 March.` */
export function disclosureSentence(d: DisclosureEntry): string {
  const verb = DISCLOSURE_VERBS[d.kind] ?? "Released";
  const fields = d.fields.length ? ` including ${d.fields.join(", ")}` : "";
  return `${verb} ${d.record_count.toLocaleString("en-US")} ${d.record_count === 1 ? "record" : "records"}${fields}, by ${d.actor_name || d.actor}, ${dayMonth(d.at)}.`;
}

/** The disclosure log of one record, for owners, admins and compliance. */
function RecordDisclosures({ appSlug, recordId }: { appSlug: string; recordId: string }) {
  const [rows, setRows] = React.useState<DisclosureEntry[] | null>(null);
  const [error, setError] = React.useState<unknown>(null);
  React.useEffect(() => {
    let live = true;
    apiClient
      .getRecordDisclosures(appSlug, recordId)
      .then((r) => live && setRows(r.disclosures))
      .catch((e) => live && setError(e));
    return () => {
      live = false;
    };
  }, [appSlug, recordId]);
  if (error !== null) return <ErrorState error={error} />;
  if (rows === null) return <Skeleton rows={2} />;
  if (rows.length === 0) return <EmptyState title="No disclosures" description="No release of this record's sensitive fields is on the log." />;
  return (
    <ul aria-label="Disclosures" className="space-y-2.5">
      {rows.map((d) => (
        <li
          key={d.id}
          className="text-sm rounded-xl bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/40 px-3.5 py-2.5"
        >
          <p className="text-[var(--md-sys-color-on-surface)]">{disclosureSentence(d)}</p>
          {d.recipient && <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] mt-0.5">To {d.recipient}</p>}
        </li>
      ))}
    </ul>
  );
}
