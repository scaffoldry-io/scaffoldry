import { formatDuration, formatDateTime } from "./utils/durationDatetime";
import { GridButton } from "./RecordButtons";
import React, { useState, useRef, useEffect, useMemo, useCallback } from "react";
import {
  useReactTable,
  getCoreRowModel,
  ColumnDef,
} from "@tanstack/react-table";
import { FieldSpec, RowDensity, FieldType, AppView, AppTable, SortRule } from "./types";
import { explainError } from "./ui/explainError";
import { AttachmentChips, type AttachedFile } from "./ui/Attachments";
import { LinkCell } from "./LinkCell";
import { linkedIds, linkTargetApp, recordLabel } from "./LinkedRecords";
import { GridValidationBar } from "./GridValidationBar";
import { UnitPicker } from "./UnitPicker";
import {
  cellIssueKey,
  fetchOrgUnits,
  isAutoPopulatedField,
  isSensitiveField,
  isUnitField,
  resolveOrgUnit,
  validateTableRecords,
  type OrgUnitOption,
} from "./gridValidation";

export type CellAddr = { recordId: string; fieldName: string };

export type SelectionRange = {
  anchor: CellAddr;
  focus: CellAddr;
};

export type DataGridProps = {
  fields: FieldSpec[];
  records: Record<string, unknown>[];
  tables?: AppTable[];
  /** The app the records belong to. A link column searches its target table through it. */
  appSlug?: string;
  rowDensity?: RowDensity;
  column_order?: string[];
  column_widths?: [string, number][];
  hidden_columns?: string[];
  frozen_through?: string;
  column_summary?: [string, string][];
  /** The sort rules in force. Shift+click on a sort entry in the column menu appends to them. */
  sort_rules?: SortRule[];
  onViewChange?: (patch: Partial<AppView>) => void;
  /** Extra content at the end of each column menu, for a host that edits the schema (the app builder). */
  renderHeaderMenu?: (field: FieldSpec, close: () => void) => React.ReactNode;
  /** A line under the header label. */
  renderHeaderNote?: (field: FieldSpec) => React.ReactNode;
  /** Lets the host own which column menu is open. Give both, or neither. */
  headerMenu?: string | null;
  onHeaderMenuChange?: (fieldName: string | null) => void;
  /** A first column drawn by the host, such as row checkboxes and row buttons. */
  leadingColumn?: { header: React.ReactNode; cell: (recordId: string) => React.ReactNode };
  /** A last header cell drawn by the host, such as an Add Field button. */
  trailingHeader?: React.ReactNode;
  /** Overrides the text of a cell. Return undefined to keep the grid's own format. */
  formatCell?: (field: FieldSpec, value: unknown) => string | undefined;
  /** Draws a full-width row above a record when it returns something. Used for group headings. */
  groupHeader?: (recordId: string) => React.ReactNode;
  /** `batchId` is the same for every cell one gesture writes, so the server can undo the gesture as one. */
  onPatch: (recordId: string, fieldName: string, value: unknown, batchId?: string) => void;
  /** Row-coalesced batch patch callback used for drag-fill, bulk edit, clear, and multi-cell paste. */
  onBatchPatch?: (
    patches: Array<{ recordId: string; changes: Record<string, unknown> }>,
    batchId: string
  ) => Promise<void> | void;
  /** Creates a new record inline from the grid footer draft row or overflow paste rows. */
  onInlineCreateRow?: (data: Record<string, unknown>) => Promise<void> | void;
  /** Opens a linked record when a user clicks a Link or Relation chip. */
  onOpenLinkedRecord?: (targetTableId: string, recordId: string, targetAppSlug?: string) => void;
  /** Triggers column filtering from the column header context menu. */
  onHeaderFilter?: (fieldName: string) => void;
  /** Asks the server to undo a batch. Resolves with the batch that the undo wrote, which undoes the undo. */
  onUndoBatch?: (batchId: string) => Promise<{ batch_id: string } | void>;
  /** Names the table in the words that say what was undone. */
  tableName?: string;
  /** Rows someone else just changed (real-time phase 2). They are marked for a moment. */
  updatedByOthers?: ReadonlySet<string>;
  /** The cell under edit, when someone else changed its value meanwhile. Its draft stays. */
  changedUnderEdit?: { recordId: string; fieldName: string } | null;
  /** Told which cell is being typed in, or none. */
  onEditingChange?: (cell: { recordId: string; fieldName: string } | null) => void;
  /** Adds an Open button to each row. It is told which record was opened. */
  onOpenRecord?: (recordId: string) => void;
  /** Optional table metadata (declared key, unit_field, unit_required, default_unit_id) for live validation & governance chrome. */
  table?: AppTable;
  /** Preloaded governed organization units for Unit columns. Loaded lazily from /orgs only when a Unit column exists. */
  orgUnits?: OrgUnitOption[];
};

type Gesture = { batchId: string; label: string; at: number };

/** Ctrl+Z reaches back this far. */
const UNDO_WINDOW_MS = 60 * 60 * 1000;

function newBatchId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/[x]/g, () => Math.floor(Math.random() * 16).toString(16));
}

type PatchRecord = {
  recordId: string;
  fieldName: string;
  oldValue: unknown;
  newValue: unknown;
};

const READ_ONLY_TYPES = new Set<FieldType>([
  "Formula",
  "Lookup",
  "Count",
  "Rollup",
  "Autonumber",
  "CreatedTime",
  "LastModifiedTime",
  "CreatedBy",
  "LastModifiedBy",
  // Files are added in the record drawer.
  "Attachment",
  // A link cell edits itself with the picker and resolves pasted labels. The grid never writes text into it.
  "Link",
]);

/** A link column the grid can search: it needs the app and the target table. */
function isLinkCell(field: FieldSpec): boolean {
  return field.field_type === "Link" && !!field.link_target_table;
}

/** Cap on new records appended from a single overflow clipboard paste. */
const MAX_PASTE_OVERFLOW_ROWS = 100;

/** Parses RFC 4180 CSV text into cell rows, respecting quoted fields and escaped quotes. */
function parseCsvGrid(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  rows.push(row);

  if (rows.length > 1) {
    const last = rows[rows.length - 1];
    if (last.length === 1 && last[0] === "") {
      rows.pop();
    }
  }
  return rows;
}

/** Parses clipboard text as TSV when tabs are present, CSV when commas delimit columns, or plain lines. */
function parseClipboardGrid(text: string): string[][] {
  if (text.includes("\t")) {
    const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    if (lines.length > 1 && lines[lines.length - 1] === "") {
      lines.pop();
    }
    return lines.map((line) => line.split("\t"));
  }
  if (text.includes(",")) {
    const csvRows = parseCsvGrid(text);
    const hasMultiCol = csvRows.some((r) => r.length > 1);
    if (hasMultiCol || csvRows.length > 1) {
      return csvRows;
    }
  }
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines.map((line) => [line]);
}

function parseCellInputValue(field: FieldSpec, rawVal: string): unknown {
  if (
    field.field_type === "Number" ||
    field.field_type === "Currency" ||
    field.field_type === "Percent" ||
    field.field_type === "Rating"
  ) {
    if (rawVal.trim() === "") return null;
    const num = Number(rawVal);
    return isNaN(num) ? rawVal : num;
  }
  if (field.field_type === "Checkbox" || field.field_type === "Boolean") {
    const low = rawVal.trim().toLowerCase();
    if (low === "true") return true;
    if (low === "false") return false;
    return rawVal;
  }
  return rawVal;
}

function isReadOnlyField(field?: FieldSpec): boolean {
  if (!field) return true;
  return READ_ONLY_TYPES.has(field.field_type);
}

function formatDisplayValue(field: FieldSpec, value: unknown, tables?: AppTable[]): string {
  if (field.field_type === "LongText") {
    const s = String(value ?? "");
    const firstLine = s.split(/\r?\n/)[0] || "";
    return firstLine;
  }
  if (field.field_type === "Duration") {
    if (value === null || value === undefined || value === "") return "—";
    const num = Number(value);
    return isNaN(num) ? String(value) : formatDuration(num, field.duration_format);
  }
  if (field.field_type === "DateTime") {
    if (value === null || value === undefined || value === "") return "—";
    return formatDateTime(String(value));
  }
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  if (field.field_type === "Relation") {
    const targetTable = tables?.find((t) => t.id === field.target_table_id);
    const displayCol = field.target_display_field || "name";
    const prefix = field.display_label_override || "";
    const ids = Array.isArray(value)
      ? value
      : typeof value === "string" && value.includes(",")
      ? value.split(",").map((s) => s.trim())
      : [String(value)];
    if (targetTable && targetTable.records) {
      return ids
        .map((id) => {
          const m = targetTable.records?.find(
            (r) => String(r.id) === String(id) || String(r.key) === String(id)
          );
          if (m) {
            return `${prefix}${m[displayCol] || m.name || m.title || id}`;
          }
          return `${prefix}${id}`;
        })
        .join(", ");
    }
    return ids.map((id) => `${prefix}${id}`).join(", ");
  }
  if (field.field_type === "Currency") {
    const symbol = field.currency_symbol || "$";
    const precision = field.precision ?? 2;
    const num = Number(value);
    return isNaN(num) ? String(value) : `${symbol}${num.toFixed(precision)}`;
  }
  if (field.field_type === "Percent") {
    return `${value}%`;
  }
  if (field.field_type === "Number") {
    const num = Number(value);
    return isNaN(num) ? String(value) : num.toLocaleString();
  }
  if (field.field_type === "Select" && field.select_options) {
    const match = field.select_options.find((o) => (typeof o === "string" ? o : o.id) === String(value));
    if (match) {
      return typeof match === "string" ? match : match.label;
    }
  }
  if (field.field_type === "MultiSelect" && field.select_options) {
    const rawIds = Array.isArray(value) ? value : [String(value)];
    const labels = rawIds.map((id) => {
      const match = field.select_options?.find((o) => (typeof o === "string" ? o : o.id) === String(id));
      return match ? (typeof match === "string" ? match : match.label) : String(id);
    });
    return labels.join(", ");
  }
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const obj = value as Record<string, any>;
    if (obj.name && obj.email) return `${obj.name} <${obj.email}>`;
    if (obj.name) return obj.name;
    if (obj.label) return obj.label;
    if (obj.importer) return `Import (${obj.importer})`;
    if (obj.actor) return obj.actor;
    return JSON.stringify(obj);
  }
  if (Array.isArray(value)) {
    return value
      .map((v) => {
        if (typeof v === "object" && v !== null) {
          const obj = v as Record<string, any>;
          if (obj.name && obj.email) return `${obj.name} <${obj.email}>`;
          return obj.name || obj.label || obj.actor || obj.email || JSON.stringify(obj);
        }
        return String(v);
      })
      .join(", ");
  }
  return String(value);
}

function getInputType(fieldType: FieldType): string {
  switch (fieldType) {
    case "Email":
      return "email";
    case "Phone":
      return "tel";
    case "Url":
      return "url";
    case "Number":
    case "Currency":
    case "Percent":
      return "number";
    case "Date":
      return "date";
    default:
      return "text";
  }
}

function getDensityClasses(rowDensity?: RowDensity): string {
  switch (rowDensity) {
    case "compact":
      return "py-1.5 px-3 text-xs";
    case "tall":
      return "py-3.5 px-4 text-sm";
    case "extra_tall":
      return "py-4.5 px-4 text-sm";
    case "medium":
    default:
      return "py-2.5 px-3.5 text-xs";
  }
}

export function DataGrid({
  fields,
  records,
  tables,
  appSlug,
  rowDensity = "medium",
  column_order,
  column_widths,
  hidden_columns,
  frozen_through,
  column_summary,
  sort_rules,
  onViewChange,
  renderHeaderMenu,
  renderHeaderNote,
  headerMenu,
  onHeaderMenuChange,
  leadingColumn,
  trailingHeader,
  groupHeader,
  formatCell,
  onPatch,
  onBatchPatch,
  onInlineCreateRow,
  onOpenLinkedRecord,
  onHeaderFilter,
  onUndoBatch,
  tableName = "this table",
  updatedByOthers,
  changedUnderEdit,
  onEditingChange,
  onOpenRecord,
  table: tableProp,
  orgUnits,
}: DataGridProps) {
  const [selection, setSelection] = useState<SelectionRange | null>(null);
  const [isEditing, setIsEditing] = useState<boolean>(false);
  const [activeLinkPicker, setActiveLinkPicker] = useState<{ recordId: string; fieldName: string } | null>(null);
  const [copyToast, setCopyToast] = useState<string | null>(null);
  const isMouseDownRef = useRef<boolean>(false);
  const [editValue, setEditValue] = useState<string>("");
  const [multiSelectOpen, setMultiSelectOpen] = useState<boolean>(false);
  const [draftMultiSelect, setDraftMultiSelect] = useState<string[]>([]);
  const [ownHeaderMenu, setOwnHeaderMenu] = useState<string | null>(null);
  const activeHeaderMenu = headerMenu !== undefined ? headerMenu : ownHeaderMenu;
  const setActiveHeaderMenu = (name: string | null) => {
    setOwnHeaderMenu(name);
    onHeaderMenuChange?.(name);
  };
  // A width being dragged. It is drawn live and sent to onViewChange once, on release.
  const [dragWidth, setDragWidth] = useState<{ name: string; width: number } | null>(null);
  const [draggedColName, setDraggedColName] = useState<string | null>(null);
  const isCancellingRef = useRef<boolean>(false);
  const editTriggerRef = useRef<"key" | "click" | "action">("click");
  const inputRef = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  const activeCellRef = useRef<HTMLElement | null>(null);
  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const [loadedOrgUnits, setLoadedOrgUnits] = useState<OrgUnitOption[]>([]);
  const [activeIssueIndex, setActiveIssueIndex] = useState<number>(-1);
  // Mouse drag-to-fill state from the bottom-right selection fill handle.
  const [fillDrag, setFillDrag] = useState<{
    sourceMinRow: number;
    sourceMaxRow: number;
    sourceMinCol: number;
    sourceMaxCol: number;
    targetMaxRow: number;
  } | null>(null);
  const fillDragRef = useRef<typeof fillDrag>(null);
  fillDragRef.current = fillDrag;
  // Multi-row bulk edit popover state in the floating selection bar.
  const [bulkEditOpen, setBulkEditOpen] = useState<boolean>(false);
  const [bulkFieldName, setBulkFieldName] = useState<string>("");
  const [bulkValue, setBulkValue] = useState<string>("");
  const [bulkBoolValue, setBulkBoolValue] = useState<boolean>(false);
  // Inline keyboard-first "+ Add row" draft row state.
  const [inlineDraftActive, setInlineDraftActive] = useState<boolean>(false);
  const [inlineDraftValues, setInlineDraftValues] = useState<Record<string, unknown>>({});
  const [inlineDraftSaving, setInlineDraftSaving] = useState<boolean>(false);
  const inlineInputRefs = useRef<Record<string, HTMLInputElement | HTMLSelectElement | null>>({});

  const effectiveTable = useMemo<AppTable>(() => {
    if (tableProp) return tableProp;
    const matched = tables?.find((t) => t.fields === fields);
    if (matched) return matched;
    return { id: "grid", name: tableName, slug: "grid", fields };
  }, [tableProp, tables, fields, tableName]);

  const hasUnitColumn = useMemo(
    () => Boolean(effectiveTable.unit_field || fields.some((f) => f.field_type === "Unit")),
    [effectiveTable.unit_field, fields]
  );

  useEffect(() => {
    if (!hasUnitColumn || orgUnits !== undefined) return;
    const controller = new AbortController();
    void fetchOrgUnits(controller.signal).then((units) => {
      if (!controller.signal.aborted) {
        setLoadedOrgUnits(units);
      }
    });
    return () => controller.abort();
  }, [hasUnitColumn, orgUnits]);

  const resolvedOrgUnits = orgUnits ?? loadedOrgUnits;

  const validationReport = useMemo(
    () => validateTableRecords(effectiveTable, records, { orgUnits: resolvedOrgUnits }),
    [effectiveTable, records, resolvedOrgUnits]
  );

  useEffect(() => {
    if (validationReport.totalCount === 0 && activeIssueIndex !== -1) {
      setActiveIssueIndex(-1);
    }
  }, [validationReport.totalCount, activeIssueIndex]);

  const hasGovernanceMetadata = useMemo(
    () =>
      Boolean(
        (effectiveTable.key && effectiveTable.key.fields.length > 0) ||
          hasUnitColumn ||
          fields.some((f) => isSensitiveField(f) || isAutoPopulatedField(f))
      ),
    [effectiveTable.key, hasUnitColumn, fields]
  );

  const showValidationBar = records.length > 0 || hasGovernanceMetadata;

  const handleFocusIssue = useCallback((recordId: string, fieldName: string, nextIdx: number) => {
    setActiveIssueIndex(nextIdx);
    const addr: CellAddr = { recordId, fieldName };
    setSelection({ anchor: addr, focus: addr });
    setIsEditing(false);
    const targetTestId = `cell-${recordId}-${fieldName}`;
    const cells = gridContainerRef.current?.querySelectorAll<HTMLElement>("[data-testid]");
    if (cells) {
      for (const el of cells) {
        if (el.getAttribute("data-testid") === targetTestId) {
          if (typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ block: "nearest", inline: "nearest" });
          }
          break;
        }
      }
    }
  }, []);

  // The cell being typed in, for the view that follows other people's changes.
  const editingRecord = isEditing ? selection?.focus.recordId : undefined;
  const editingField = isEditing ? selection?.focus.fieldName : undefined;
  useEffect(() => {
    onEditingChange?.(editingRecord && editingField ? { recordId: editingRecord, fieldName: editingField } : null);
  }, [onEditingChange, editingRecord, editingField]);

  // The grid keeps no old values. It keeps which batches this person wrote, so the server can undo them.
  const gestures = useRef<Gesture[]>([]);
  const undone = useRef<Gesture[]>([]);

  // Visible and Ordered Fields
  const visibleFields = useMemo(() => {
    const hiddenSet = new Set(hidden_columns || []);
    const unhidden = fields.filter((f) => !hiddenSet.has(f.name));

    if (column_order && column_order.length > 0) {
      const orderMap = new Map(column_order.map((name, idx) => [name, idx]));
      return [...unhidden].sort((a, b) => {
        const idxA = orderMap.has(a.name) ? orderMap.get(a.name)! : 9999;
        const idxB = orderMap.has(b.name) ? orderMap.get(b.name)! : 9999;
        return idxA - idxB;
      });
    }

    return unhidden;
  }, [fields, hidden_columns, column_order]);

  const editableBulkFields = useMemo(
    () =>
      visibleFields.filter(
        (f) => !isReadOnlyField(f) && f.field_type !== "Button" && f.field_type !== "Relation"
      ),
    [visibleFields]
  );

  const MIN_COLUMN_WIDTH = 72;
  const widthsMap = useMemo(() => {
    const map = new Map<string, number>();
    (column_widths || []).forEach(([name, w]) => {
      map.set(name, Math.max(MIN_COLUMN_WIDTH, w));
    });
    return map;
  }, [column_widths]);

  const getRecordId = useCallback(
    (record: Record<string, unknown>, index: number): string => {
      return String(record.id ?? record.key ?? index + 1);
    },
    []
  );

  /** Remembers a gesture and the batch it wrote. Returns the batch id to send with each of its patches. */
  const pushUndoGesture = useCallback((gesture: PatchRecord[], batchId: string = newBatchId(), verb?: string): string => {
    if (gesture.length === 0) return batchId;
    const words = verb
      ? `${verb} ${gesture.length} ${gesture.length === 1 ? "cell" : "cells"}`
      : gesture.length === 1
        ? "editing a cell"
        : `changing ${gesture.length} cells`;
    gestures.current.push({ batchId, label: words, at: Date.now() });
    if (gestures.current.length > 50) gestures.current.shift();
    undone.current = [];
    return batchId;
  }, []);

  const dispatchCellPatches = useCallback(
    (gesture: PatchRecord[], batchId: string, verb?: string) => {
      if (gesture.length === 0) return;
      pushUndoGesture(gesture, batchId, verb);
      if (onBatchPatch) {
        const byRow = new Map<string, Record<string, unknown>>();
        for (const p of gesture) {
          let changes = byRow.get(p.recordId);
          if (!changes) {
            changes = {};
            byRow.set(p.recordId, changes);
          }
          changes[p.fieldName] = p.newValue;
        }
        const patches = Array.from(byRow.entries()).map(([recordId, changes]) => ({
          recordId,
          changes,
        }));
        void Promise.resolve(onBatchPatch(patches, batchId)).catch((e) => {
          setCopyToast(explainError(e).message);
          setTimeout(() => setCopyToast(null), 2500);
        });
      } else {
        for (const p of gesture) {
          onPatch(p.recordId, p.fieldName, p.newValue, batchId);
        }
      }
    },
    [pushUndoGesture, onBatchPatch, onPatch]
  );

  const handleUndo = useCallback(async () => {
    if (!onUndoBatch) return;
    const cutoff = Date.now() - UNDO_WINDOW_MS;
    const last = [...gestures.current].reverse().find((g) => g.at >= cutoff);
    if (!last) return;
    try {
      const result = await onUndoBatch(last.batchId);
      gestures.current = gestures.current.filter((g) => g !== last);
      if (result && typeof result === "object" && "batch_id" in result && result.batch_id) {
        undone.current.push({ batchId: result.batch_id, label: last.label, at: Date.now() });
      }
      setCopyToast(`Undid ${last.label} in ${tableName}.`);
    } catch (e) {
      setCopyToast(explainError(e).message);
    }
    setTimeout(() => setCopyToast(null), 2500);
  }, [onUndoBatch, tableName]);

  const handleRedo = useCallback(async () => {
    if (!onUndoBatch) return;
    const next = undone.current[undone.current.length - 1];
    if (!next) return;
    try {
      const result = await onUndoBatch(next.batchId);
      undone.current.pop();
      if (result && typeof result === "object" && "batch_id" in result && result.batch_id) {
        gestures.current.push({ batchId: result.batch_id, label: next.label, at: Date.now() });
      }
      setCopyToast(`Redid ${next.label} in ${tableName}.`);
    } catch (e) {
      setCopyToast(explainError(e).message);
    }
    setTimeout(() => setCopyToast(null), 2500);
  }, [onUndoBatch, tableName]);

  const getSelectionBounds = useCallback(() => {
    if (!selection) return { minRow: 0, maxRow: 0, minCol: 0, maxCol: 0 };
    const { anchor, focus } = selection;

    const anchorRowIdx = records.findIndex(
      (r, idx) => getRecordId(r, idx) === anchor.recordId
    );
    const anchorColIdx = visibleFields.findIndex((f) => f.name === anchor.fieldName);
    const focusRowIdx = records.findIndex(
      (r, idx) => getRecordId(r, idx) === focus.recordId
    );
    const focusColIdx = visibleFields.findIndex((f) => f.name === focus.fieldName);

    const aRow = anchorRowIdx !== -1 ? anchorRowIdx : 0;
    const fRow = focusRowIdx !== -1 ? focusRowIdx : 0;
    const aCol = anchorColIdx !== -1 ? anchorColIdx : 0;
    const fCol = focusColIdx !== -1 ? focusColIdx : 0;

    return {
      minRow: Math.min(aRow, fRow),
      maxRow: Math.max(aRow, fRow),
      minCol: Math.min(aCol, fCol),
      maxCol: Math.max(aCol, fCol),
    };
  }, [selection, records, visibleFields, getRecordId]);

  const isCellSelected = useCallback(
    (recordId: string, fieldName: string) => {
      if (!selection) return false;
      const { minRow, maxRow, minCol, maxCol } = getSelectionBounds();

      const rowIdx = records.findIndex(
        (r, idx) => getRecordId(r, idx) === recordId
      );
      const colIdx = visibleFields.findIndex((f) => f.name === fieldName);

      if (rowIdx === -1 || colIdx === -1) return false;
      return (
        rowIdx >= minRow &&
        rowIdx <= maxRow &&
        colIdx >= minCol &&
        colIdx <= maxCol
      );
    },
    [selection, getSelectionBounds, records, visibleFields, getRecordId]
  );

  // The header is drawn by renderHeader, called in the <thead>. It is not a TanStack header component,
  // so opening a menu does not remount the header and a held reference to its buttons stays valid.
  const columns = useMemo<ColumnDef<Record<string, unknown>>[]>(() => {
    return visibleFields.map((field) => ({
      id: field.name,
      accessorFn: (row) => row[field.name],
      header: field.label,
    }));
  }, [visibleFields]);

  /** A plain click replaces the rules with this one. Shift+click adds it, or flips its direction if it is already there. */
  const nextSortRules = (fieldName: string, direction: SortRule["direction"], append: boolean): SortRule[] => {
    const rule: SortRule = { id: `sort-${fieldName}`, field_name: fieldName, direction };
    if (!append) return [rule];
    const current = sort_rules || [];
    return current.some((r) => r.field_name === fieldName)
      ? current.map((r) => (r.field_name === fieldName ? rule : r))
      : [...current, rule];
  };

  const setColumnWidth = (name: string, width: number) => {
    const next = Math.max(MIN_COLUMN_WIDTH, Math.round(width));
    const list: [string, number][] = [...(column_widths || [])];
    const at = list.findIndex(([n]) => n === name);
    if (at === -1) list.push([name, next]);
    else list[at] = [name, next];
    onViewChange?.({ column_widths: list });
  };

  const startResize = (e: React.MouseEvent, name: string) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const th = (e.currentTarget as HTMLElement).closest("th");
    const startWidth = widthsMap.get(name) ?? th?.getBoundingClientRect().width ?? MIN_COLUMN_WIDTH;
    let latest = startWidth;
    let moved = false;
    const onMove = (ev: MouseEvent) => {
      moved = true;
      latest = Math.max(MIN_COLUMN_WIDTH, startWidth + ev.clientX - startX);
      setDragWidth({ name, width: latest });
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      setDragWidth(null);
      if (moved) setColumnWidth(name, latest);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

  const onResizeKey = (e: React.KeyboardEvent, name: string, current: number) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    e.stopPropagation();
    const step = e.shiftKey ? 32 : 8;
    setColumnWidth(name, current + (e.key === "ArrowRight" ? step : -step));
  };

  const renderHeader = (field: FieldSpec) => {
    const isKeyField = Boolean(effectiveTable.key?.fields.includes(field.name));
    const isUnit = isUnitField(field, effectiveTable);
    const isSensitive = isSensitiveField(field);
    const isAuto = isAutoPopulatedField(field);

    return (
    <div className="select-none w-full group">
    <div className="flex items-center justify-between gap-1.5">
      <div className="flex items-center gap-1.5 truncate">
        {isKeyField && (
          <span
            role="img"
            aria-label="Declared business key"
            title="Declared business key"
            className="text-[11px] leading-none text-[var(--md-sys-color-primary)] shrink-0"
          >
            🔑
          </span>
        )}
        {isUnit && (
          <span
            role="img"
            aria-label="Governed unit column"
            title={field.hierarchy ? `Governed unit (${field.hierarchy})` : "Governed unit"}
            className="text-[11px] leading-none text-[var(--md-sys-color-info)] shrink-0"
          >
            🏛
          </span>
        )}
        {isSensitive && (
          <span
            role="img"
            aria-label="Sensitive field"
            title="Sensitive field"
            className="text-[11px] leading-none text-[var(--md-sys-color-bad)] shrink-0"
          >
            🛡
          </span>
        )}
        {isAuto && (
          <span
            role="img"
            aria-label={`Auto-populated ${field.field_type} column`}
            title={`Auto-populated (${field.field_type})`}
            className="text-[11px] leading-none text-[var(--md-sys-color-tertiary)] shrink-0"
          >
            ✦
          </span>
        )}
        <span className="font-semibold text-[var(--md-sys-color-on-surface)]">
          {field.label}
        </span>
        {field.ferpa_sensitive && (
          <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-[var(--md-sys-color-bad-container)] text-[var(--md-sys-color-on-bad-container)] font-semibold">
            FERPA
          </span>
        )}
        {field.field_type === "Relation" && field.linked_dataset_id && (
          <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)] font-semibold">
            🔗 {field.linked_dataset_id}
          </span>
        )}
      </div>

      {/* Column Menu Trigger */}
      <div className="relative">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setActiveHeaderMenu(activeHeaderMenu === field.name ? null : field.name);
          }}
          className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded-full hover:bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)] cursor-pointer transition-colors"
          data-testid={`column-menu-btn-${field.name}`}
          aria-label={`Column options for ${field.label}`}
        >
          ▾
        </button>

        {/* Popover Header Menu */}
        {activeHeaderMenu === field.name && (
          <div
            className="absolute z-50 right-0 top-full mt-1.5 w-56 bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/60 rounded-2xl shadow-[var(--md-sys-elevation-3)] py-1.5 text-xs text-[var(--md-sys-color-on-surface)]"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={(e) => {
                setActiveHeaderMenu(null);
                onViewChange?.({ sort_rules: nextSortRules(field.name, "asc", e.shiftKey) });
              }}
              className="w-full text-left px-3.5 py-2 hover:bg-[var(--md-sys-state-hover)] cursor-pointer transition-colors"
            >
              Sort Ascending
            </button>
            <button
              type="button"
              onClick={(e) => {
                setActiveHeaderMenu(null);
                onViewChange?.({ sort_rules: nextSortRules(field.name, "desc", e.shiftKey) });
              }}
              className="w-full text-left px-3.5 py-2 hover:bg-[var(--md-sys-state-hover)] cursor-pointer transition-colors"
            >
              Sort Descending
            </button>
            {onHeaderFilter && (
              <button
                type="button"
                data-testid={`header-filter-${field.name}`}
                onClick={() => {
                  setActiveHeaderMenu(null);
                  onHeaderFilter(field.name);
                }}
                className="w-full text-left px-3.5 py-2 hover:bg-[var(--md-sys-state-hover)] cursor-pointer transition-colors"
              >
                Filter by this column
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setActiveHeaderMenu(null);
                const currentHidden = hidden_columns || [];
                if (!currentHidden.includes(field.name)) {
                  onViewChange?.({
                    hidden_columns: [...currentHidden, field.name],
                  });
                }
              }}
              className="w-full text-left px-3.5 py-2 hover:bg-[var(--md-sys-state-hover)] cursor-pointer text-[var(--md-sys-color-bad)] transition-colors"
            >
              Hide Column
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveHeaderMenu(null);
                onViewChange?.({ frozen_through: field.name });
              }}
              className="w-full text-left px-3.5 py-2 hover:bg-[var(--md-sys-state-hover)] cursor-pointer border-t border-[var(--md-sys-color-outline-variant)]/40 transition-colors"
            >
              Freeze through this column
            </button>

            {(field.field_type === "Number" ||
              field.field_type === "Currency" ||
              field.field_type === "Percent") && (
              <div className="border-t border-[var(--md-sys-color-outline-variant)]/40 pt-1">
                <div className="px-3.5 py-1 text-[10px] font-semibold text-[var(--md-sys-color-on-surface-variant)] uppercase tracking-wider">
                  Summary
                </div>
                {["sum", "avg", "min", "max", "count", "none"].map((agg) => (
                  <button
                    key={agg}
                    type="button"
                    onClick={() => {
                      setActiveHeaderMenu(null);
                      const curSummaries = (column_summary || []).filter(
                        ([name]) => name !== field.name
                      );
                      const nextSummaries =
                        agg === "none"
                          ? curSummaries
                          : [...curSummaries, [field.name, agg] as [string, string]];
                      onViewChange?.({ column_summary: nextSummaries });
                    }}
                    className="w-full text-left px-4 py-1.5 hover:bg-[var(--md-sys-state-hover)] cursor-pointer text-xs transition-colors"
                  >
                    {agg.toUpperCase()}
                  </button>
                ))}
              </div>
            )}
            {renderHeaderMenu?.(field, () => setActiveHeaderMenu(null))}
          </div>
        )}
      </div>
    </div>
    {renderHeaderNote?.(field)}
    </div>
    );
  };

  const table = useReactTable({
    data: records,
    columns,
    getCoreRowModel: getCoreRowModel(),
  });

  const moveFocus = useCallback(
    (direction: "up" | "down" | "left" | "right", shiftKey: boolean = false) => {
      if (!selection || records.length === 0 || visibleFields.length === 0) return;

      const currentRowIdx = records.findIndex(
        (r, idx) => getRecordId(r, idx) === selection.focus.recordId
      );
      const currentColIdx = visibleFields.findIndex(
        (f) => f.name === selection.focus.fieldName
      );

      if (currentRowIdx === -1 || currentColIdx === -1) return;

      let nextRowIdx = currentRowIdx;
      let nextColIdx = currentColIdx;

      switch (direction) {
        case "up":
          nextRowIdx = Math.max(currentRowIdx - 1, 0);
          break;
        case "down":
          nextRowIdx = Math.min(currentRowIdx + 1, records.length - 1);
          break;
        case "left":
          if (currentColIdx > 0) {
            nextColIdx = currentColIdx - 1;
          } else if (currentRowIdx > 0) {
            nextRowIdx = currentRowIdx - 1;
            nextColIdx = visibleFields.length - 1;
          }
          break;
        case "right":
          if (currentColIdx < visibleFields.length - 1) {
            nextColIdx = currentColIdx + 1;
          } else if (currentRowIdx < records.length - 1) {
            nextRowIdx = currentRowIdx + 1;
            nextColIdx = 0;
          }
          break;
      }

      const nextRecordId = getRecordId(records[nextRowIdx], nextRowIdx);
      const nextFieldName = visibleFields[nextColIdx].name;
      const nextCell: CellAddr = { recordId: nextRecordId, fieldName: nextFieldName };

      if (shiftKey) {
        setSelection({
          anchor: selection.anchor,
          focus: nextCell,
        });
        setIsEditing(false);
      } else {
        setSelection({
          anchor: nextCell,
          focus: nextCell,
        });
      }
    },
    [selection, records, visibleFields, getRecordId]
  );

  const commitEdit = useCallback(
    (recordId: string, field: FieldSpec, valueToCommit: string) => {
      if (isCancellingRef.current) return;
      let finalValue: unknown = valueToCommit;
      if (
        field.field_type === "Number" ||
        field.field_type === "Currency" ||
        field.field_type === "Percent"
      ) {
        if (valueToCommit.trim() === "") {
          finalValue = null;
        } else {
          const num = Number(valueToCommit);
          finalValue = isNaN(num) ? valueToCommit : num;
        }
      }
      const record = records.find((r, idx) => getRecordId(r, idx) === recordId);
      const oldValue = record?.[field.name];
      const batchId = pushUndoGesture([{ recordId, fieldName: field.name, oldValue, newValue: finalValue }]);
      onPatch(recordId, field.name, finalValue, batchId);
    },
    [records, getRecordId, onPatch, pushUndoGesture]
  );

  const handleClear = useCallback(() => {
    if (!selection) return;
    const { minRow, maxRow, minCol, maxCol } = getSelectionBounds();
    const gesture: PatchRecord[] = [];
    const batchId = newBatchId();

    for (let r = minRow; r <= maxRow; r++) {
      const rec = records[r];
      const recId = getRecordId(rec, r);
      for (let c = minCol; c <= maxCol; c++) {
        const field = visibleFields[c];
        if (!isReadOnlyField(field)) {
          const oldVal = rec?.[field.name];
          gesture.push({
            recordId: recId,
            fieldName: field.name,
            oldValue: oldVal,
            newValue: "",
          });
        }
      }
    }

    if (gesture.length > 0) {
      dispatchCellPatches(gesture, batchId, "clearing");
    }
  }, [selection, getSelectionBounds, records, visibleFields, getRecordId, dispatchCellPatches]);

  const handleFillDown = useCallback(() => {
    if (!selection) return;
    const { minRow, maxRow, minCol, maxCol } = getSelectionBounds();
    if (minRow === maxRow) return;

    const gesture: PatchRecord[] = [];
    const batchId = newBatchId();
    for (let c = minCol; c <= maxCol; c++) {
      const field = visibleFields[c];
      if (isReadOnlyField(field)) continue;
      const topRecord = records[minRow];
      const topVal = topRecord?.[field.name];

      for (let r = minRow + 1; r <= maxRow; r++) {
        const rec = records[r];
        const recId = getRecordId(rec, r);
        const oldVal = rec?.[field.name];
        gesture.push({
          recordId: recId,
          fieldName: field.name,
          oldValue: oldVal,
          newValue: topVal,
        });
      }
    }

    if (gesture.length > 0) {
      dispatchCellPatches(gesture, batchId, "filling");
    }
  }, [selection, getSelectionBounds, records, visibleFields, getRecordId, dispatchCellPatches]);

  const handleCopy = useCallback(async () => {
    if (!selection) return;
    const { minRow, maxRow, minCol, maxCol } = getSelectionBounds();
    const rows: string[] = [];
    for (let r = minRow; r <= maxRow; r++) {
      const rowRecord = records[r];
      const cols: string[] = [];
      for (let c = minCol; c <= maxCol; c++) {
        const field = visibleFields[c];
        const val = rowRecord?.[field.name];
        cols.push(val !== undefined && val !== null ? String(val) : "");
      }
      rows.push(cols.join("\t"));
    }
    const tsv = rows.join("\n");
    if (navigator?.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(tsv);
      } catch {
        setCopyToast("Could not copy. Allow clipboard access and try again.");
        setTimeout(() => setCopyToast(null), 2500);
        return;
      }
    }
    const count = (maxRow - minRow + 1) * (maxCol - minCol + 1);
    setCopyToast(`Copied ${count} cell${count > 1 ? "s" : ""} to clipboard`);
    setTimeout(() => setCopyToast(null), 2500);
  }, [selection, getSelectionBounds, records, visibleFields]);

  useEffect(() => {
    const handleMouseUp = () => {
      isMouseDownRef.current = false;
      const drag = fillDragRef.current;
      if (!drag) return;
      fillDragRef.current = null;
      setFillDrag(null);
      if (drag.targetMaxRow <= drag.sourceMaxRow) return;

      const gesture: PatchRecord[] = [];
      const sourceLen = drag.sourceMaxRow - drag.sourceMinRow + 1;
      for (let r = drag.sourceMaxRow + 1; r <= drag.targetMaxRow; r++) {
        const rec = records[r];
        if (!rec) continue;
        const recId = getRecordId(rec, r);
        const srcRowIdx = drag.sourceMinRow + ((r - drag.sourceMaxRow - 1) % sourceLen);
        const srcRec = records[srcRowIdx];
        for (let c = drag.sourceMinCol; c <= drag.sourceMaxCol; c++) {
          const field = visibleFields[c];
          if (isReadOnlyField(field)) continue;
          gesture.push({
            recordId: recId,
            fieldName: field.name,
            oldValue: rec[field.name],
            newValue: srcRec?.[field.name],
          });
        }
      }

      if (gesture.length > 0) {
        dispatchCellPatches(gesture, newBatchId(), "filling");
        const anchorRec = records[drag.sourceMinRow];
        const focusRec = records[drag.targetMaxRow];
        const anchorField = visibleFields[drag.sourceMinCol];
        const focusField = visibleFields[drag.sourceMaxCol];
        if (anchorRec && focusRec && anchorField && focusField) {
          setSelection({
            anchor: { recordId: getRecordId(anchorRec, drag.sourceMinRow), fieldName: anchorField.name },
            focus: { recordId: getRecordId(focusRec, drag.targetMaxRow), fieldName: focusField.name },
          });
        }
      }
    };
    window.addEventListener("mouseup", handleMouseUp);
    return () => window.removeEventListener("mouseup", handleMouseUp);
  }, [records, visibleFields, getRecordId, dispatchCellPatches]);

  useEffect(() => {
    const handleWindowCopy = (e: ClipboardEvent) => {
      if (!selection || isEditing) return;
      const activeEl = document.activeElement;
      if (activeEl && (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA")) return;
      e.preventDefault();
      handleCopy();
    };
    window.addEventListener("copy", handleWindowCopy);
    return () => window.removeEventListener("copy", handleWindowCopy);
  }, [selection, isEditing, handleCopy]);

  const handlePaste = useCallback(async () => {
    if (!selection) return;
    const targetFocus = selection.focus;
    const startRowIdx = records.findIndex(
      (r, idx) => getRecordId(r, idx) === targetFocus.recordId
    );
    const startColIdx = visibleFields.findIndex((f) => f.name === targetFocus.fieldName);
    if (startRowIdx === -1 || startColIdx === -1) return;

    let text = "";
    if (navigator?.clipboard?.readText) {
      try {
        text = await navigator.clipboard.readText();
      } catch (e) {
        setCopyToast(explainError(e).message || "Could not read clipboard.");
        setTimeout(() => setCopyToast(null), 2500);
        return;
      }
    }
    if (!text) return;

    const parsedRows = parseClipboardGrid(text);
    const gesture: PatchRecord[] = [];
    const overflowRows: Record<string, unknown>[] = [];
    const batchId = newBatchId();

    parsedRows.forEach((rawCells, rOffset) => {
      const targetRowIdx = startRowIdx + rOffset;
      if (targetRowIdx < records.length) {
        const record = records[targetRowIdx];
        const recId = getRecordId(record, targetRowIdx);

        rawCells.forEach((rawVal, cOffset) => {
          const targetColIdx = startColIdx + cOffset;
          if (targetColIdx >= visibleFields.length) return;
          const field = visibleFields[targetColIdx];
          if (isReadOnlyField(field)) return;

          const parsedVal = parseCellInputValue(field, rawVal);
          const oldVal = record[field.name];
          gesture.push({
            recordId: recId,
            fieldName: field.name,
            oldValue: oldVal,
            newValue: parsedVal,
          });
        });
      } else if (onInlineCreateRow && overflowRows.length < MAX_PASTE_OVERFLOW_ROWS) {
        const draft: Record<string, unknown> = {};
        rawCells.forEach((rawVal, cOffset) => {
          const targetColIdx = startColIdx + cOffset;
          if (targetColIdx >= visibleFields.length) return;
          const field = visibleFields[targetColIdx];
          if (isReadOnlyField(field) || field.field_type === "Button" || field.field_type === "Relation") return;
          draft[field.name] = parseCellInputValue(field, rawVal);
        });
        if (Object.keys(draft).length > 0) {
          overflowRows.push(draft);
        }
      }
    });

    if (gesture.length > 0) {
      dispatchCellPatches(gesture, batchId, "pasting");
    }

    if (onInlineCreateRow && overflowRows.length > 0) {
      try {
        for (const draft of overflowRows) {
          await onInlineCreateRow(draft);
        }
      } catch (e) {
        setCopyToast(explainError(e).message);
        setTimeout(() => setCopyToast(null), 2500);
      }
    }
  }, [selection, records, visibleFields, getRecordId, dispatchCellPatches, onInlineCreateRow]);

  const handleOpenBulkEdit = useCallback(() => {
    if (!selection || editableBulkFields.length === 0) return;
    if (bulkEditOpen) {
      setBulkEditOpen(false);
      return;
    }
    const activeField = editableBulkFields.find((f) => f.name === selection.focus.fieldName);
    const defaultField = activeField ?? editableBulkFields[0];
    setBulkFieldName(defaultField.name);
    setBulkValue("");
    setBulkBoolValue(false);
    setBulkEditOpen(true);
  }, [selection, editableBulkFields, bulkEditOpen]);

  const handleApplyBulkEdit = useCallback(() => {
    if (!selection) return;
    const field = editableBulkFields.find((f) => f.name === bulkFieldName);
    if (!field) return;

    const { minRow, maxRow } = getSelectionBounds();
    const finalVal: unknown =
      field.field_type === "Checkbox" || field.field_type === "Boolean"
        ? bulkBoolValue
        : parseCellInputValue(field, bulkValue);

    const gesture: PatchRecord[] = [];
    for (let r = minRow; r <= maxRow; r++) {
      const rec = records[r];
      if (!rec) continue;
      const recId = getRecordId(rec, r);
      gesture.push({
        recordId: recId,
        fieldName: field.name,
        oldValue: rec[field.name],
        newValue: finalVal,
      });
    }

    if (gesture.length > 0) {
      dispatchCellPatches(gesture, newBatchId(), "bulk editing");
    }
    setBulkEditOpen(false);
  }, [selection, editableBulkFields, bulkFieldName, getSelectionBounds, bulkBoolValue, bulkValue, records, getRecordId, dispatchCellPatches]);

  const activateInlineDraft = useCallback(() => {
    if (!onInlineCreateRow || editableBulkFields.length === 0) return;
    setIsEditing(false);
    setBulkEditOpen(false);
    setInlineDraftValues({});
    setInlineDraftActive(true);
  }, [onInlineCreateRow, editableBulkFields]);

  useEffect(() => {
    if (inlineDraftActive && editableBulkFields.length > 0) {
      inlineInputRefs.current[editableBulkFields[0].name]?.focus();
    }
  }, [inlineDraftActive, editableBulkFields]);

  useEffect(() => {
    if (!selection && bulkEditOpen) {
      setBulkEditOpen(false);
    }
  }, [selection, bulkEditOpen]);

  const submitInlineDraft = useCallback(async () => {
    if (!onInlineCreateRow || inlineDraftSaving) return;
    const draft: Record<string, unknown> = {};
    for (const field of editableBulkFields) {
      const raw = inlineDraftValues[field.name];
      if (raw === undefined) continue;
      if (typeof raw === "string") {
        if (raw === "") continue;
        draft[field.name] = parseCellInputValue(field, raw);
      } else {
        draft[field.name] = raw;
      }
    }
    setInlineDraftSaving(true);
    try {
      await onInlineCreateRow(draft);
      setInlineDraftValues({});
      setTimeout(() => {
        if (editableBulkFields.length > 0) {
          inlineInputRefs.current[editableBulkFields[0].name]?.focus();
        }
      }, 0);
    } catch (e) {
      setCopyToast(explainError(e).message);
      setTimeout(() => setCopyToast(null), 2500);
    } finally {
      setInlineDraftSaving(false);
    }
  }, [onInlineCreateRow, inlineDraftSaving, editableBulkFields, inlineDraftValues]);

  const handleInlineDraftKeyDown = useCallback(
    (e: React.KeyboardEvent, fieldName: string) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        setInlineDraftValues({});
        setInlineDraftActive(false);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        void submitInlineDraft();
        return;
      }
      if (e.key === "Tab") {
        const idx = editableBulkFields.findIndex((f) => f.name === fieldName);
        if (idx === -1) return;
        const targetIdx = e.shiftKey ? idx - 1 : idx + 1;
        if (targetIdx >= 0 && targetIdx < editableBulkFields.length) {
          e.preventDefault();
          inlineInputRefs.current[editableBulkFields[targetIdx].name]?.focus();
        }
      }
    },
    [editableBulkFields, submitInlineDraft]
  );

  const handleCellClick = (
    e: React.MouseEvent,
    recordId: string,
    field: FieldSpec,
    currentValue: unknown
  ) => {
    isCancellingRef.current = false;
    const clickedCell: CellAddr = { recordId, fieldName: field.name };

    if (e.shiftKey && selection) {
      setSelection({
        anchor: selection.anchor,
        focus: clickedCell,
      });
      setIsEditing(false);
      return;
    }

    const isSameCell =
      selection?.focus.recordId === recordId &&
      selection?.focus.fieldName === field.name;

    // If clicking cell that is already being edited, do not reset editValue
    if (isSameCell && isEditing) {
      return;
    }

    // If another cell was being edited, commit its edit before switching cells
    if (isEditing && selection && !isCancellingRef.current) {
      const prevField = visibleFields.find(
        (f) => f.name === selection.focus.fieldName
      );
      if (prevField) {
        commitEdit(selection.focus.recordId, prevField, editValue);
      }
    }

    setSelection({
      anchor: clickedCell,
      focus: clickedCell,
    });

    if (isReadOnlyField(field)) {
      setIsEditing(false);
      return;
    }

    if (field.field_type === "Checkbox") {
      setIsEditing(false);
      return;
    }

    if (field.field_type === "Rating") {
      setIsEditing(false);
      return;
    }

    if (field.field_type === "MultiSelect") {
      const arr = Array.isArray(currentValue)
        ? (currentValue as string[])
        : typeof currentValue === "string" && currentValue
        ? currentValue.split(",").map((s) => s.trim())
        : [];
      setDraftMultiSelect(arr);
      setMultiSelectOpen(true);
      setIsEditing(true);
      return;
    }

    editTriggerRef.current = "click";
    setIsEditing(true);
    setEditValue(
      currentValue !== undefined && currentValue !== null
        ? String(currentValue)
        : ""
    );
  };

  const handleInputKeyDown = (
    e: React.KeyboardEvent,
    recordId: string,
    field: FieldSpec
  ) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      commitEdit(recordId, field, editValue);
      setIsEditing(false);
      if (e.shiftKey) {
        moveFocus("up");
      } else {
        moveFocus("down");
      }
    } else if (e.key === "Tab") {
      e.preventDefault();
      commitEdit(recordId, field, editValue);
      setIsEditing(false);
      if (e.shiftKey) {
        moveFocus("left");
      } else {
        moveFocus("right");
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      isCancellingRef.current = true;
      setIsEditing(false);
    }
  };

  const handleCellKeyDown = (
    e: React.KeyboardEvent,
    recordId: string,
    field: FieldSpec,
    currentValue: unknown
  ) => {
    const targetTag = (e.target as HTMLElement).tagName.toLowerCase();
    if (targetTag === "input" || targetTag === "select" || targetTag === "textarea") {
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
      e.preventDefault();
      handleUndo();
      return;
    }

    if (
      (e.ctrlKey || e.metaKey) &&
      ((e.shiftKey && e.key.toLowerCase() === "z") || e.key.toLowerCase() === "y")
    ) {
      e.preventDefault();
      handleRedo();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
      e.preventDefault();
      handleCopy();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") {
      // A link cell reads the paste itself, as labels to look up.
      if (field.field_type === "Link") return;
      e.preventDefault();
      handlePaste();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
      e.preventDefault();
      handleFillDown();
      return;
    }

    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      handleClear();
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      moveFocus("up", e.shiftKey);
      return;
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      moveFocus("down", e.shiftKey);
      return;
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      moveFocus("left", e.shiftKey);
      return;
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      moveFocus("right", e.shiftKey);
      return;
    } else if (e.key === "Tab") {
      e.preventDefault();
      if (e.shiftKey) moveFocus("left");
      else moveFocus("right");
      return;
    }

    if (isReadOnlyField(field)) {
      return;
    }

    if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      if (field.field_type === "Checkbox") {
        onPatch(recordId, field.name, !currentValue);
      } else if (field.field_type === "MultiSelect") {
        const arr = Array.isArray(currentValue)
          ? (currentValue as string[])
          : typeof currentValue === "string" && currentValue
          ? currentValue.split(",").map((s) => s.trim())
          : [];
        setDraftMultiSelect(arr);
        setMultiSelectOpen(true);
        setIsEditing(true);
      } else if (field.field_type !== "Rating") {
        isCancellingRef.current = false;
        setIsEditing(true);
        setEditValue(
          currentValue !== undefined && currentValue !== null
            ? String(currentValue)
            : ""
        );
      }
    } else if (
      e.key.length === 1 &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      field.field_type !== "Checkbox" &&
      field.field_type !== "Select" &&
      field.field_type !== "MultiSelect" &&
      field.field_type !== "Rating"
    ) {
      const isSingleCell =
        selection?.anchor.recordId === selection?.focus.recordId &&
        selection?.anchor.fieldName === selection?.focus.fieldName;
      if (isSingleCell) {
        isCancellingRef.current = false;
        editTriggerRef.current = "key";
        setIsEditing(true);
        setEditValue(e.key);
      }
    }
  };

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      if (
        editTriggerRef.current !== "key" &&
        "select" in inputRef.current &&
        typeof inputRef.current.select === "function"
      ) {
        inputRef.current.select();
      }
    }
  }, [isEditing]);

  useEffect(() => {
    if (!isEditing && !inlineDraftActive && !bulkEditOpen && selection && activeCellRef.current) {
      activeCellRef.current.focus();
    }
  }, [isEditing, inlineDraftActive, bulkEditOpen, selection]);

  const densityClass = getDensityClasses(rowDensity);

  // Compute footer column summary
  const summaryByField = useMemo(() => {
    const map = new Map<string, string>();
    if (column_summary && column_summary.length > 0) {
      column_summary.forEach(([name, agg]) => {
        map.set(name, agg);
      });
    } else {
      // Default: sum for Number and Currency, nothing otherwise
      visibleFields.forEach((f) => {
        if (f.field_type === "Number" || f.field_type === "Currency") {
          map.set(f.name, "sum");
        }
      });
    }
    return map;
  }, [column_summary, visibleFields]);

  const columnSummaries = useMemo(() => {
    const res: Record<string, string> = {};
    visibleFields.forEach((field) => {
      const agg = summaryByField.get(field.name);
      if (!agg || agg === "none") return;

      const nums: number[] = [];
      let count = 0;
      records.forEach((r) => {
        const val = r[field.name];
        if (val !== null && val !== undefined && val !== "") {
          count++;
          const n = Number(val);
          if (!isNaN(n)) nums.push(n);
        }
      });

      let calculated = "";
      if (agg === "count") {
        calculated = `${count}`;
      } else if (nums.length > 0) {
        switch (agg) {
          case "sum": {
            const sumVal = nums.reduce((a, b) => a + b, 0);
            calculated = `${sumVal}`;
            break;
          }
          case "avg": {
            const avgVal = nums.reduce((a, b) => a + b, 0) / nums.length;
            calculated = `${Number(avgVal.toFixed(2))}`;
            break;
          }
          case "min": {
            const minVal = Math.min(...nums);
            calculated = `${minVal}`;
            break;
          }
          case "max": {
            const maxVal = Math.max(...nums);
            calculated = `${maxVal}`;
            break;
          }
        }
      }

      if (calculated) {
        res[field.name] = calculated;
      }
    });
    return res;
  }, [visibleFields, summaryByField, records]);

  return (
    <div
      ref={gridContainerRef}
      className="w-full overflow-x-auto select-text font-sans rounded-2xl bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)]"
    >
      {showValidationBar && (
        <GridValidationBar
          report={validationReport}
          table={effectiveTable}
          fields={visibleFields}
          activeIssueIndex={activeIssueIndex}
          onFocusIssue={handleFocusIssue}
        />
      )}
      <table className="w-full text-left text-xs border-collapse">
        <thead>
          {table.getHeaderGroups().map((headerGroup) => (
            <tr
              key={headerGroup.id}
              className="bg-[var(--md-sys-color-surface-container-low)] border-b border-[var(--md-sys-color-outline-variant)]/50 text-[var(--md-sys-color-on-surface-variant)] font-semibold"
            >
              {leadingColumn && leadingColumn.header}
              {onOpenRecord && <th className="py-3 px-2.5 w-16"><span className="sr-only">Open</span></th>}
              {headerGroup.headers.map((header) => {
                const colName = header.column.id;
                const width = widthsMap.get(colName);
                const shownWidth = dragWidth?.name === colName ? dragWidth.width : width;
                const isFrozen =
                  frozen_through &&
                  visibleFields.findIndex((f) => f.name === colName) <=
                    visibleFields.findIndex((f) => f.name === frozen_through);

                return (
                  <th
                    key={header.id}
                    draggable
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setActiveHeaderMenu(colName);
                    }}
                    onDragStart={() => setDraggedColName(colName)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (draggedColName && draggedColName !== colName) {
                        const curOrder =
                          column_order && column_order.length > 0
                            ? [...column_order]
                            : visibleFields.map((f) => f.name);
                        const fromIdx = curOrder.indexOf(draggedColName);
                        const toIdx = curOrder.indexOf(colName);
                        if (fromIdx !== -1 && toIdx !== -1) {
                          curOrder.splice(fromIdx, 1);
                          curOrder.splice(toIdx, 0, draggedColName);
                          onViewChange?.({ column_order: curOrder });
                        }
                      }
                      setDraggedColName(null);
                    }}
                    style={{ width: shownWidth ? `${shownWidth}px` : undefined }}
                    className={`py-3 px-3.5 min-w-[72px] border-r border-[var(--md-sys-color-outline-variant)]/30 last:border-r-0 relative ${
                      isFrozen ? "sticky left-0 bg-[var(--md-sys-color-surface-container)] z-20" : ""
                    }`}
                  >
                    {header.isPlaceholder
                      ? null
                      : renderHeader(visibleFields.find((f) => f.name === colName) as FieldSpec)}
                    <div
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={`Resize ${visibleFields.find((f) => f.name === colName)?.label ?? colName}`}
                      aria-valuemin={MIN_COLUMN_WIDTH}
                      aria-valuenow={Math.round(shownWidth ?? 0)}
                      tabIndex={0}
                      draggable={false}
                      data-testid={`resize-handle-${colName}`}
                      onMouseDown={(e) => startResize(e, colName)}
                      onKeyDown={(e) =>
                        onResizeKey(
                          e,
                          colName,
                          shownWidth ?? (e.currentTarget.closest("th")?.getBoundingClientRect().width || MIN_COLUMN_WIDTH)
                        )
                      }
                      onClick={(e) => e.stopPropagation()}
                      className="absolute top-0 right-0 h-full w-1.5 cursor-col-resize hover:bg-[var(--md-sys-color-primary)]/50 focus:bg-[var(--md-sys-color-primary)]/70 focus:outline-none transition-colors"
                    />
                  </th>
                );
              })}
              {trailingHeader}
            </tr>
          ))}
        </thead>
        <tbody className="divide-y divide-[var(--md-sys-color-outline-variant)]/40">
          {table.getRowModel().rows.map((row, rowIdx) => {
            const recordId = getRecordId(row.original, rowIdx);
            const updated = updatedByOthers?.has(recordId) ?? false;
            const heading = groupHeader?.(recordId);
            return (
              <React.Fragment key={row.id}>
              {heading && (
                <tr>
                  <td colSpan={visibleFields.length + (leadingColumn ? 1 : 0) + (onOpenRecord ? 1 : 0)} className="p-0">
                    {heading}
                  </td>
                </tr>
              )}
              <tr
                data-updated={updated ? "true" : undefined}
                className={`hover:bg-[var(--md-sys-state-hover)] transition-colors ${updated ? "bg-[var(--md-sys-color-warn-container)]/50" : ""}`}
              >
                {leadingColumn && leadingColumn.cell(recordId)}
                {onOpenRecord && (
                  <td className="px-2.5 border-r border-[var(--md-sys-color-outline-variant)]/30">
                    <button
                      type="button"
                      aria-label={`Open ${String(row.original[visibleFields[0]?.name] || recordId)}`}
                      onClick={() => onOpenRecord(recordId)}
                      className="px-2.5 py-0.5 rounded-full border border-[var(--md-sys-color-outline-variant)] text-[11px] font-medium text-[var(--md-sys-color-primary)] hover:bg-[var(--md-sys-color-primary-container)]/60 cursor-pointer transition-colors"
                    >
                      Open
                    </button>
                  </td>
                )}
                {row.getVisibleCells().map((cell, cellIdx) => {
                  const fieldName = cell.column.id;
                  const field = visibleFields.find((f) => f.name === fieldName);
                  if (!field) return null;

                  const cellVal = cell.getValue();
                  const isFocus =
                    selection?.focus.recordId === recordId &&
                    selection?.focus.fieldName === fieldName;
                  const selected = isCellSelected(recordId, fieldName);
                  const isCellEditing = isFocus && isEditing;
                  const readOnly = isReadOnlyField(field);
                  const fieldIsUnit = isUnitField(field, effectiveTable);
                  const fieldIsAuto = isAutoPopulatedField(field);
                  const cellIssue = validationReport.issuesByCell.get(cellIssueKey(recordId, fieldName));
                  const resolvedUnit = fieldIsUnit
                    ? resolveOrgUnit(cellVal, resolvedOrgUnits, field.hierarchy)
                    : undefined;

                  const { minRow, maxRow, minCol, maxCol } = getSelectionBounds();
                  const colIdx = visibleFields.findIndex((f) => f.name === fieldName);

                  const isTopEdge = selected && rowIdx === minRow;
                  const isBottomEdge = selected && rowIdx === maxRow;
                  const isLeftEdge = selected && colIdx === minCol;
                  const isRightEdge = selected && colIdx === maxCol;
                  const isBottomRightCorner = selected && isBottomEdge && isRightEdge;
                  const isFillPreview = Boolean(
                    fillDrag &&
                      rowIdx > fillDrag.sourceMaxRow &&
                      rowIdx <= fillDrag.targetMaxRow &&
                      colIdx >= fillDrag.sourceMinCol &&
                      colIdx <= fillDrag.sourceMaxCol
                  );

                  const borderClasses = selected
                    ? `${isTopEdge ? "border-t-2 border-t-[var(--md-sys-color-primary)]" : ""} ${
                        isBottomEdge ? "border-b-2 border-b-[var(--md-sys-color-primary)]" : ""
                      } ${isLeftEdge ? "border-l-2 border-l-[var(--md-sys-color-primary)]" : ""} ${
                        isRightEdge ? "border-r-2 border-r-[var(--md-sys-color-primary)]" : ""
                      }`
                    : "";

                  return (
                    <td
                      key={cell.id}
                      ref={isFocus && !isCellEditing && !(appSlug && isLinkCell(field)) ? (activeCellRef as React.RefObject<HTMLTableCellElement>) : undefined}
                      tabIndex={isFocus ? 0 : -1}
                      data-testid={`cell-${recordId}-${fieldName}`}
                      data-focused={isFocus ? "true" : "false"}
                      data-selected={selected ? "true" : "false"}
                      data-editing={isCellEditing ? "true" : "false"}
                      data-fill-preview={isFillPreview ? "true" : undefined}
                      data-invalid={cellIssue ? "true" : undefined}
                      aria-invalid={cellIssue ? "true" : undefined}
                      title={cellIssue ? cellIssue.message : undefined}
                      onMouseDown={(e) => {
                        if (e.button !== 0) return;
                        const targetTag = (e.target as HTMLElement).tagName.toLowerCase();
                        if (targetTag === "input" || targetTag === "select" || targetTag === "button" || targetTag === "a") return;
                        isMouseDownRef.current = true;
                        const cellAddr: CellAddr = { recordId, fieldName: field.name };
                        if (e.shiftKey && selection) {
                          setSelection({ anchor: selection.anchor, focus: cellAddr });
                          setIsEditing(false);
                        } else {
                          setSelection({ anchor: cellAddr, focus: cellAddr });
                        }
                      }}
                      onMouseEnter={() => {
                        if (fillDragRef.current) {
                          const nextTarget = Math.max(fillDragRef.current.sourceMaxRow, rowIdx);
                          if (fillDragRef.current.targetMaxRow !== nextTarget) {
                            const nextDrag = { ...fillDragRef.current, targetMaxRow: nextTarget };
                            fillDragRef.current = nextDrag;
                            setFillDrag(nextDrag);
                          }
                          return;
                        }
                        if (isMouseDownRef.current && selection) {
                          const cellAddr: CellAddr = { recordId, fieldName: field.name };
                          setSelection((prev) => (prev ? { anchor: prev.anchor, focus: cellAddr } : null));
                          setIsEditing(false);
                        }
                      }}
                      onMouseMove={() => {
                        if (fillDragRef.current) {
                          const nextTarget = Math.max(fillDragRef.current.sourceMaxRow, rowIdx);
                          if (fillDragRef.current.targetMaxRow !== nextTarget) {
                            const nextDrag = { ...fillDragRef.current, targetMaxRow: nextTarget };
                            fillDragRef.current = nextDrag;
                            setFillDrag(nextDrag);
                          }
                        }
                      }}
                      onClick={(e) => {
                        const targetTag = (e.target as HTMLElement).tagName.toLowerCase();
                        if (targetTag === "input" || targetTag === "button" || targetTag === "select" || targetTag === "a") return;
                        handleCellClick(e, recordId, field, cellVal);
                      }}
                      onKeyDown={(e) =>
                        handleCellKeyDown(e, recordId, field, cellVal)
                      }
                      className={`relative border-r border-[var(--md-sys-color-outline-variant)]/30 last:border-r-0 outline-none transition-shadow ${densityClass} ${
                        isFillPreview
                          ? "outline-dashed outline-2 outline-[var(--md-sys-color-primary)] -outline-offset-2 bg-[var(--md-sys-color-primary-container)]/20"
                          : isFocus
                          ? cellIssue
                            ? "ring-2 ring-[var(--md-sys-color-bad)] ring-inset z-10 bg-[var(--md-sys-color-bad-container)]/40"
                            : "ring-2 ring-[var(--md-sys-color-primary)] ring-inset z-10 bg-[var(--md-sys-color-primary-container)]/25"
                          : selected
                          ? "bg-[var(--md-sys-color-primary-container)]/40"
                          : cellIssue
                          ? cellIssue.severity === "error"
                            ? "bg-[var(--md-sys-color-bad-container)]/35 ring-1 ring-inset ring-[var(--md-sys-color-bad)]/50"
                            : "bg-[var(--md-sys-color-warn-container)]/35 ring-1 ring-inset ring-[var(--md-sys-color-warn)]/50"
                          : ""
                      } ${borderClasses}`}
                    >
                      {cellIdx === 0 && updated && <span className="sr-only">Updated by someone else</span>}
                      {isCellEditing && changedUnderEdit?.recordId === recordId && changedUnderEdit.fieldName === fieldName && (
                        <span role="status" className="block mb-0.5 text-[10px] font-semibold text-[var(--md-sys-color-warn)]">
                          Changed by someone else
                        </span>
                      )}
                      {/* Checkbox Type */}
                      {field.field_type === "Checkbox" ? (
                        <div className="flex items-center">
                          <input
                            type="checkbox"
                            checked={Boolean(cellVal)}
                            onChange={(e) => {
                              const oldVal = Boolean(cellVal);
                              const newVal = e.target.checked;
                              const batchId = pushUndoGesture([
                                {
                                  recordId,
                                  fieldName: field.name,
                                  oldValue: oldVal,
                                  newValue: newVal,
                                },
                              ]);
                              onPatch(recordId, field.name, newVal, batchId);
                            }}
                            className="rounded accent-[var(--md-sys-color-primary)] cursor-pointer h-4 w-4"
                          />
                        </div>
                      ) : field.field_type === "Rating" ? (
                        /* Rating Type */
                        <div className="flex items-center gap-1">
                          {[1, 2, 3, 4, 5].map((star) => (
                            <button
                              key={star}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const clickedCell: CellAddr = {
                                  recordId,
                                  fieldName: field.name,
                                };
                                setSelection({
                                  anchor: clickedCell,
                                  focus: clickedCell,
                                });
                                const batchId = pushUndoGesture([
                                  {
                                    recordId,
                                    fieldName: field.name,
                                    oldValue: cellVal,
                                    newValue: star,
                                  },
                                ]);
                                onPatch(recordId, field.name, star, batchId);
                              }}
                              className={`text-sm cursor-pointer transition-colors ${
                                star <= Number(cellVal || 0)
                                  ? "text-amber-500 hover:text-amber-600"
                                  : "text-[var(--md-sys-color-outline-variant)] hover:text-amber-400"
                              }`}
                              aria-label={`Rate ${star}`}
                            >
                              ★
                            </button>
                          ))}
                        </div>
                      ) : field.field_type === "Select" && isCellEditing ? (
                        /* Select Editing */
                        <select
                          ref={inputRef as React.RefObject<HTMLSelectElement>}
                          value={String(cellVal ?? "")}
                          onChange={(e) => {
                            commitEdit(recordId, field, e.target.value);
                            setIsEditing(false);
                          }}
                          onKeyDown={(e) =>
                            handleInputKeyDown(e, recordId, field)
                          }
                          onClick={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                          onBlur={() => {
                            setIsEditing(false);
                          }}
                          className="w-full px-2 py-0.5 text-xs rounded-lg border border-[var(--md-sys-color-primary)] bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)] focus:outline-none"
                        >
                          <option value="">Select...</option>
                          {(field.select_options || []).map((rawOpt) => {
                            const opt = typeof rawOpt === "string" ? { id: rawOpt, label: rawOpt } : rawOpt;
                            return (
                              <option key={opt.id} value={opt.id}>
                                {opt.label}
                              </option>
                            );
                          })}
                        </select>
                      ) : field.field_type === "MultiSelect" && isCellEditing && multiSelectOpen ? (
                        /* MultiSelect Popover */
                        <div className="relative">
                          <div className="text-[var(--md-sys-color-on-surface)]">
                            {(formatCell?.(field, cellVal) ?? formatDisplayValue(field, cellVal, tables))}
                          </div>
                          <div className="absolute z-30 top-full left-0 mt-1.5 min-w-[190px] bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/60 rounded-2xl shadow-[var(--md-sys-elevation-3)] p-3 flex flex-col gap-1.5">
                            <div className="text-[11px] font-semibold text-[var(--md-sys-color-on-surface-variant)] pb-1.5 border-b border-[var(--md-sys-color-outline-variant)]/40">
                              {field.label}
                            </div>
                            {(field.select_options || []).map((rawOpt) => {
                              const opt = typeof rawOpt === "string" ? { id: rawOpt, label: rawOpt } : rawOpt;
                              const checked = draftMultiSelect.includes(opt.id);
                              return (
                                <label
                                  key={opt.id}
                                  className="flex items-center gap-2 text-xs text-[var(--md-sys-color-on-surface)] cursor-pointer hover:bg-[var(--md-sys-state-hover)] p-1.5 rounded-lg"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) => {
                                      if (e.target.checked) {
                                        setDraftMultiSelect((prev) => [...prev, opt.id]);
                                      } else {
                                        setDraftMultiSelect((prev) =>
                                          prev.filter((o) => o !== opt.id)
                                        );
                                      }
                                    }}
                                    className="rounded accent-[var(--md-sys-color-primary)]"
                                  />
                                  <span>{opt.label}</span>
                                </label>
                              );
                            })}
                            <div className="pt-2 border-t border-[var(--md-sys-color-outline-variant)]/40 flex justify-end">
                              <button
                                type="button"
                                onClick={() => {
                                  setMultiSelectOpen(false);
                                  setIsEditing(false);
                                  const batchId = pushUndoGesture([
                                    {
                                      recordId,
                                      fieldName: field.name,
                                      oldValue: cellVal,
                                      newValue: draftMultiSelect,
                                    },
                                  ]);
                                  onPatch(recordId, field.name, draftMultiSelect, batchId);
                                }}
                                className="m3-btn-filled !py-1 !px-3 !text-xs cursor-pointer"
                              >
                                Done
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : fieldIsUnit && isCellEditing && !readOnly ? (
                        /* Governed Unit Picker Editing */
                        <UnitPicker
                          compact
                          autoFocus
                          label={field.label}
                          value={editValue}
                          units={resolvedOrgUnits}
                          hierarchy={field.hierarchy}
                          defaultUnitId={effectiveTable.default_unit_id}
                          required={Boolean(
                            field.required ||
                              (effectiveTable.unit_field === field.name && effectiveTable.unit_required)
                          )}
                          error={cellIssue?.message}
                          onChange={(nextVal) => {
                            setEditValue(nextVal);
                            const matched = resolveOrgUnit(nextVal, resolvedOrgUnits, field.hierarchy);
                            if (matched || nextVal === "") {
                              commitEdit(recordId, field, matched ? matched.id : "");
                              setIsEditing(false);
                            }
                          }}
                          onBlur={() => {
                            if (!isCancellingRef.current) {
                              commitEdit(recordId, field, editValue);
                            }
                            setIsEditing(false);
                          }}
                          onEscape={() => {
                            isCancellingRef.current = true;
                            setIsEditing(false);
                          }}
                        />
                      ) : isCellEditing && !readOnly ? (
                        /* Text, Email, Phone, Url, Number, Currency, Percent, Date */
                        <input
                          ref={inputRef as React.RefObject<HTMLInputElement>}
                          type={getInputType(field.field_type)}
                          value={editValue}
                          onChange={(e) => setEditValue(e.target.value)}
                          onKeyDown={(e) =>
                            handleInputKeyDown(e, recordId, field)
                          }
                          onClick={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                          onBlur={() => {
                            if (!isCancellingRef.current) {
                              commitEdit(recordId, field, editValue);
                            }
                            setIsEditing(false);
                          }}
                          className="w-full px-2 py-0.5 text-xs rounded-lg border border-[var(--md-sys-color-primary)] bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)] focus:outline-none"
                        />
                      ) : appSlug && isLinkCell(field) ? (
                        (() => {
                          const target = tables?.find((t) => t.id === field.link_target_table);
                          const ids = linkedIds(cellVal);
                          const one = field.link_cardinality === "One";
                          return (
                            <LinkCell
                              appSlug={linkTargetApp(field, appSlug as string)}
                              tableId={field.link_target_table as string}
                              label={field.label}
                              cardinality={one ? "one" : "many"}
                              value={ids.map((id) => ({ id, label: recordLabel(target, target?.records?.find((r) => String(r.id) === id), id) }))}
                              canOpen={onOpenLinkedRecord ? () => true : undefined}
                              onOpen={
                                onOpenLinkedRecord
                                  ? (linkedRecordId) =>
                                      onOpenLinkedRecord(
                                        field.link_target_table || field.target_table_id || "",
                                        linkedRecordId,
                                        field.link_target_app
                                      )
                                  : undefined
                              }
                              cellRef={isFocus ? (el) => (activeCellRef.current = el) : undefined}
                              onChange={(next) => {
                                const patchVal = one ? (next[0]?.id ?? null) : next.map((n) => n.id);
                                const batchId = pushUndoGesture([{ recordId, fieldName: field.name, oldValue: cellVal, newValue: patchVal }]);
                                onPatch(recordId, field.name, patchVal, batchId);
                              }}
                            />
                          );
                        })()
                      ) : field.field_type === "Relation" ? (
                        /* Linked Field (Airtable-style Relation) */
                        <div className="relative inline-flex items-center gap-1.5 flex-wrap">
                          {(() => {
                            const targetTable = tables?.find((t) => t.id === field.target_table_id);
                            const displayCol = field.target_display_field || "name";
                            const prefix = field.display_label_override || "";
                            const rawVal = cellVal;
                            const ids = Array.isArray(rawVal)
                              ? rawVal.map(String)
                              : typeof rawVal === "string" && rawVal.includes(",")
                              ? rawVal.split(",").map((s) => s.trim())
                              : rawVal !== null && rawVal !== undefined && rawVal !== ""
                              ? [String(rawVal)]
                              : [];

                            const filteredCandidates = (targetTable?.records || []).filter((tr) => {
                              if (!field.link_filter || !field.link_filter.field) return true;
                              const val = String(tr[field.link_filter.field] ?? "").toLowerCase();
                              const expected = String(field.link_filter.value ?? "").toLowerCase();
                              if (field.link_filter.operator === "equals") return val === expected;
                              if (field.link_filter.operator === "not_equals") return val !== expected;
                              if (field.link_filter.operator === "contains") return val.includes(expected);
                              return true;
                            });

                            const isPickerOpen =
                              activeLinkPicker?.recordId === recordId &&
                              activeLinkPicker?.fieldName === field.name;

                            return (
                              <>
                                {ids.length > 0 ? (
                                  ids.map((id) => {
                                    const matched = targetTable?.records?.find(
                                      (r) => String(r.id) === id || String(r.key) === id
                                    );
                                    const label = matched
                                      ? `${prefix}${matched[displayCol] || matched.name || matched.title || id}`
                                      : `${prefix}${id}`;
                                    return onOpenLinkedRecord ? (
                                      <button
                                        key={id}
                                        type="button"
                                        data-testid={`link-pill-${recordId}-${id}`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onOpenLinkedRecord(
                                            field.target_table_id || field.link_target_table || "",
                                            id,
                                            field.link_target_app
                                          );
                                        }}
                                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)] hover:brightness-95 underline decoration-dotted underline-offset-2 cursor-pointer transition-all"
                                      >
                                        <span className="text-[10px]" aria-hidden="true">🔗</span>
                                        <span>{label}</span>
                                      </button>
                                    ) : (
                                      <span
                                        key={id}
                                        data-testid={`link-pill-${recordId}-${id}`}
                                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)]"
                                      >
                                        <span className="text-[10px]">🔗</span>
                                        <span>{label}</span>
                                      </span>
                                    );
                                  })
                                ) : (
                                  <span className="text-[var(--md-sys-color-on-surface-variant)] text-xs italic">Empty link</span>
                                )}

                                <button
                                  type="button"
                                  data-testid={`open-link-picker-${recordId}-${field.name}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setActiveLinkPicker(
                                      isPickerOpen ? null : { recordId, fieldName: field.name }
                                    );
                                  }}
                                  className="px-1.5 py-0.5 rounded-full text-[var(--md-sys-color-tertiary)] hover:bg-[var(--md-sys-color-tertiary-container)]/60 text-xs font-bold cursor-pointer transition-colors"
                                  title="Add or edit linked records"
                                >
                                  +
                                </button>

                                {isPickerOpen && (
                                  <div
                                    data-testid={`link-record-picker-${recordId}-${field.name}`}
                                    className="absolute z-50 left-0 top-full mt-1.5 min-w-[210px] max-w-xs bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/60 rounded-2xl shadow-[var(--md-sys-elevation-3)] p-3 space-y-2 text-xs"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <div className="font-semibold text-[var(--md-sys-color-on-surface)] border-b border-[var(--md-sys-color-outline-variant)]/40 pb-1.5 flex items-center justify-between">
                                      <span>Link to {targetTable?.name || "Record"}</span>
                                      <button
                                        type="button"
                                        onClick={() => setActiveLinkPicker(null)}
                                        className="text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)] cursor-pointer"
                                      >
                                        ✕
                                      </button>
                                    </div>

                                    {field.link_filter && (
                                      <div className="text-[10px] text-[var(--md-sys-color-on-tertiary-container)] bg-[var(--md-sys-color-tertiary-container)]/60 px-2 py-1 rounded-lg font-mono">
                                        Filter: {field.link_filter.field} {field.link_filter.operator} &quot;{field.link_filter.value}&quot;
                                      </div>
                                    )}

                                    <div className="max-h-40 overflow-y-auto space-y-1">
                                      {filteredCandidates.map((tr) => {
                                        const trId = String(tr.id);
                                        const isLinked = ids.includes(trId);
                                        const trLabel = `${prefix}${tr[displayCol] || tr.name || tr.title || trId}`;
                                        return (
                                          <button
                                            key={trId}
                                            type="button"
                                            onClick={() => {
                                              const isMultiple = field.cardinality === "multiple" || field.allow_multiple;
                                              let nextIds: string[];
                                              if (isMultiple) {
                                                nextIds = isLinked
                                                  ? ids.filter((id) => id !== trId)
                                                  : [...ids, trId];
                                              } else {
                                                nextIds = isLinked ? [] : [trId];
                                                setActiveLinkPicker(null);
                                              }
                                              const patchVal = isMultiple ? nextIds : (nextIds[0] || "");
                                              const batchId = pushUndoGesture([
                                                {
                                                  recordId,
                                                  fieldName: field.name,
                                                  oldValue: cellVal,
                                                  newValue: patchVal,
                                                },
                                              ]);
                                              onPatch(recordId, field.name, patchVal, batchId);
                                            }}
                                            className={`w-full text-left px-2.5 py-1.5 rounded-xl flex items-center justify-between cursor-pointer transition-colors ${
                                              isLinked
                                                ? "bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)] font-semibold"
                                                : "hover:bg-[var(--md-sys-state-hover)] text-[var(--md-sys-color-on-surface)]"
                                            }`}
                                          >
                                            <span className="truncate">{trLabel}</span>
                                            {isLinked && <span className="text-[var(--md-sys-color-tertiary)] text-xs">✓</span>}
                                          </button>
                                        );
                                      })}
                                      {filteredCandidates.length === 0 && (
                                        <div className="text-[var(--md-sys-color-on-surface-variant)] text-center py-2 text-[11px]">
                                          No records match filter
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                )}
                              </>
                            );
                          })()}
                        </div>
                      ) : field.field_type === "Attachment" ? (
                        <AttachmentChips value={Array.isArray(cellVal) ? (cellVal as AttachedFile[]) : []} />
                      ) : field.field_type === "Button" && appSlug ? (
                        <GridButton appSlug={appSlug} recordId={String(recordId)} field={field.name} label={field.label} />
                      ) : (
                        /* Non-editing display */
                        <div className="flex items-center justify-between gap-1.5 text-[var(--md-sys-color-on-surface)] min-h-[1.25rem]">
                          {field.field_type === "MultiSelect" && cellVal !== null && cellVal !== undefined && cellVal !== "" ? (
                            <span className="flex flex-wrap gap-1">
                              {(formatCell?.(field, cellVal) ?? formatDisplayValue(field, cellVal, tables))
                                .split(", ")
                                .map((label) => (
                                  <span
                                    key={label}
                                    className="px-2.5 py-0.5 rounded-full text-[10px] font-medium bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]"
                                  >
                                    {label}
                                  </span>
                                ))}
                            </span>
                          ) : fieldIsUnit && resolvedUnit ? (
                            <span className="inline-flex items-center gap-1.5 min-w-0">
                              <span className="truncate font-medium">{resolvedUnit.name}</span>
                              <span className="shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-[var(--md-sys-color-info-container)] text-[var(--md-sys-color-on-info-container)]">
                                {resolvedUnit.code}
                              </span>
                            </span>
                          ) : (
                          <span
                            className={`${
                              field.field_type === "Number" ||
                              field.field_type === "Currency" ||
                              field.field_type === "Percent"
                                ? "font-mono font-medium text-[var(--md-sys-color-ok)]"
                                : readOnly
                                ? "text-[var(--md-sys-color-on-surface-variant)] font-mono"
                                : ""
                            }`}
                          >
                            {(formatCell?.(field, cellVal) ?? formatDisplayValue(field, cellVal, tables))}
                          </span>
                          )}
                          <div className="flex items-center gap-1 shrink-0">
                            {fieldIsAuto && cellVal !== null && cellVal !== undefined && cellVal !== "" && (
                              <span
                                className="text-[9px] px-1.5 py-0.5 rounded-full bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                                title={`Auto-populated (${field.field_type})`}
                              >
                                Auto
                              </span>
                            )}
                            {cellIssue && (
                              <span
                                role="img"
                                aria-label={cellIssue.message}
                                title={cellIssue.message}
                                className={`inline-flex items-center justify-center text-[11px] font-bold ${
                                  cellIssue.severity === "error"
                                    ? "text-[var(--md-sys-color-bad)]"
                                    : "text-[var(--md-sys-color-warn)]"
                                }`}
                              >
                                ⚠
                              </span>
                            )}
                          </div>
                        </div>
                      )}
                      {cellIssue && isFocus && !isCellEditing && (
                        <div
                          role="status"
                          data-testid={`cell-issue-popover-${recordId}-${fieldName}`}
                          onClick={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                          className="absolute z-40 left-0 top-full mt-1 min-w-[230px] max-w-xs rounded-2xl border border-[var(--md-sys-color-outline-variant)]/70 bg-[var(--md-sys-color-surface-container-lowest)] shadow-[var(--md-sys-elevation-3)] p-2.5 space-y-2 text-[11px]"
                        >
                          <div
                            className={`flex items-start gap-1.5 font-medium ${
                              cellIssue.severity === "error"
                                ? "text-[var(--md-sys-color-bad)]"
                                : "text-[var(--md-sys-color-warn)]"
                            }`}
                          >
                            <span aria-hidden="true">⚠</span>
                            <span>{cellIssue.message}</span>
                          </div>
                          {cellIssue.suggestions && cellIssue.suggestions.length > 0 && (
                            <div className="flex flex-wrap gap-1 pt-1 border-t border-[var(--md-sys-color-outline-variant)]/40">
                              {cellIssue.suggestions.map((unit) => (
                                <button
                                  key={unit.id}
                                  type="button"
                                  onClick={() => {
                                    const batchId = pushUndoGesture([
                                      {
                                        recordId,
                                        fieldName: field.name,
                                        oldValue: cellVal,
                                        newValue: unit.id,
                                      },
                                    ]);
                                    onPatch(recordId, field.name, unit.id, batchId);
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] hover:brightness-95 font-medium cursor-pointer"
                                >
                                  <span>Use {unit.name} ({unit.code})</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                      {isBottomRightCorner && (
                        <div
                          data-testid="grid-fill-handle"
                          onMouseDown={(e) => {
                            if (e.button !== 0) return;
                            e.preventDefault();
                            e.stopPropagation();
                            const bounds = getSelectionBounds();
                            const initial = {
                              sourceMinRow: bounds.minRow,
                              sourceMaxRow: bounds.maxRow,
                              sourceMinCol: bounds.minCol,
                              sourceMaxCol: bounds.maxCol,
                              targetMaxRow: bounds.maxRow,
                            };
                            fillDragRef.current = initial;
                            setFillDrag(initial);
                          }}
                          className="absolute -bottom-1 -right-1 w-2.5 h-2.5 rounded-xs bg-[var(--md-sys-color-primary)] border border-[var(--md-sys-color-surface-container-lowest)] z-20 cursor-crosshair"
                          title="Drag down to fill cells"
                        />
                      )}
                    </td>
                  );
                })}
              </tr>
              </React.Fragment>
            );
          })}
          {onInlineCreateRow && editableBulkFields.length > 0 && (
            <tr
              data-testid="grid-inline-add-row"
              className={
                inlineDraftActive
                  ? "bg-[var(--md-sys-color-primary-container)]/15 border-t-2 border-[var(--md-sys-color-primary)]/40"
                  : "bg-[var(--md-sys-color-surface-container-low)]/50 hover:bg-[var(--md-sys-color-surface-container-low)] border-t border-[var(--md-sys-color-outline-variant)]/40 transition-colors"
              }
            >
              {!inlineDraftActive ? (
                <td
                  colSpan={
                    visibleFields.length +
                    (leadingColumn ? 1 : 0) +
                    (onOpenRecord ? 1 : 0) +
                    (trailingHeader ? 1 : 0)
                  }
                  className="p-0"
                >
                  <button
                    type="button"
                    data-testid="grid-inline-add-row-btn"
                    onClick={activateInlineDraft}
                    className="w-full text-left py-2.5 px-3.5 text-xs font-medium text-[var(--md-sys-color-primary)] hover:bg-[var(--md-sys-color-primary-container)]/30 cursor-pointer transition-colors"
                  >
                    + Add row
                  </button>
                </td>
              ) : (
                <>
                  {leadingColumn && (
                    <td className="px-2.5 text-[10px] font-semibold text-[var(--md-sys-color-primary)]">
                      New
                    </td>
                  )}
                  {onOpenRecord && (
                    <td className="px-2.5 text-[10px] font-semibold text-[var(--md-sys-color-primary)]">
                      New
                    </td>
                  )}
                  {visibleFields.map((field) => {
                    const isEditable =
                      !isReadOnlyField(field) &&
                      field.field_type !== "Button" &&
                      field.field_type !== "Relation";
                    if (!isEditable) {
                      return (
                        <td
                          key={field.name}
                          className={`${densityClass} border-r border-[var(--md-sys-color-outline-variant)]/30 last:border-r-0 text-[var(--md-sys-color-on-surface-variant)]/60 italic`}
                        >
                          Auto
                        </td>
                      );
                    }
                    if (field.field_type === "Checkbox" || field.field_type === "Boolean") {
                      return (
                        <td
                          key={field.name}
                          className={`${densityClass} border-r border-[var(--md-sys-color-outline-variant)]/30 last:border-r-0`}
                        >
                          <input
                            ref={(el) => {
                              inlineInputRefs.current[field.name] = el;
                            }}
                            type="checkbox"
                            aria-label={`New row ${field.label}`}
                            data-testid={`inline-add-input-${field.name}`}
                            checked={Boolean(inlineDraftValues[field.name])}
                            disabled={inlineDraftSaving}
                            onChange={(e) =>
                              setInlineDraftValues((prev) => ({
                                ...prev,
                                [field.name]: e.target.checked,
                              }))
                            }
                            onKeyDown={(e) => handleInlineDraftKeyDown(e, field.name)}
                            className="rounded accent-[var(--md-sys-color-primary)] cursor-pointer h-4 w-4"
                          />
                        </td>
                      );
                    }
                    if (field.field_type === "Select") {
                      return (
                        <td
                          key={field.name}
                          className={`${densityClass} border-r border-[var(--md-sys-color-outline-variant)]/30 last:border-r-0`}
                        >
                          <select
                            ref={(el) => {
                              inlineInputRefs.current[field.name] = el;
                            }}
                            aria-label={`New row ${field.label}`}
                            data-testid={`inline-add-input-${field.name}`}
                            value={String(inlineDraftValues[field.name] ?? "")}
                            disabled={inlineDraftSaving}
                            onChange={(e) =>
                              setInlineDraftValues((prev) => ({
                                ...prev,
                                [field.name]: e.target.value,
                              }))
                            }
                            onKeyDown={(e) => handleInlineDraftKeyDown(e, field.name)}
                            className="w-full px-2 py-1 text-xs rounded-lg border border-[var(--md-sys-color-outline-variant)] focus:border-[var(--md-sys-color-primary)] bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)] focus:outline-none"
                          >
                            <option value="">Select {field.label}...</option>
                            {(field.select_options || []).map((rawOpt) => {
                              const opt =
                                typeof rawOpt === "string" ? { id: rawOpt, label: rawOpt } : rawOpt;
                              return (
                                <option key={opt.id} value={opt.id}>
                                  {opt.label}
                                </option>
                              );
                            })}
                          </select>
                        </td>
                      );
                    }
                    return (
                      <td
                        key={field.name}
                        className={`${densityClass} border-r border-[var(--md-sys-color-outline-variant)]/30 last:border-r-0`}
                      >
                        <input
                          ref={(el) => {
                            inlineInputRefs.current[field.name] = el;
                          }}
                          type={getInputType(field.field_type)}
                          aria-label={`New row ${field.label}`}
                          placeholder={field.label}
                          data-testid={`inline-add-input-${field.name}`}
                          value={String(inlineDraftValues[field.name] ?? "")}
                          disabled={inlineDraftSaving}
                          onChange={(e) =>
                            setInlineDraftValues((prev) => ({
                              ...prev,
                              [field.name]: e.target.value,
                            }))
                          }
                          onKeyDown={(e) => handleInlineDraftKeyDown(e, field.name)}
                          className="w-full px-2 py-1 text-xs rounded-lg border border-[var(--md-sys-color-outline-variant)] focus:border-[var(--md-sys-color-primary)] bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)] focus:outline-none"
                        />
                      </td>
                    );
                  })}
                  {trailingHeader && (
                    <td className="px-2 py-1.5 text-[10px] text-[var(--md-sys-color-on-surface-variant)] whitespace-nowrap">
                      Enter to add
                    </td>
                  )}
                </>
              )}
            </tr>
          )}
        </tbody>
        {/* Footer Summary Row */}
        {visibleFields.some((f) => columnSummaries[f.name]) && (
        <tfoot>
          <tr className="bg-[var(--md-sys-color-surface-container-low)] font-mono text-[11px] text-[var(--md-sys-color-on-surface-variant)] border-t border-[var(--md-sys-color-outline-variant)]/50">
            {leadingColumn && <td />}
            {onOpenRecord && <td />}
            {visibleFields.map((field) => {
              const summaryText = columnSummaries[field.name];
              return (
                <td
                  key={field.name}
                  data-testid={`summary-${field.name}`}
                  className="py-2.5 px-3.5 border-r border-[var(--md-sys-color-outline-variant)]/30 last:border-r-0 font-medium"
                >
                  {summaryText ? (
                    <span className="text-[var(--md-sys-color-on-surface)]">{summaryText}</span>
                  ) : (
                    <span className="text-[var(--md-sys-color-outline)]">—</span>
                  )}
                </td>
              );
            })}
          </tr>
        </tfoot>
        )}
      </table>
      {(() => {
        const { minRow, maxRow, minCol, maxCol } = getSelectionBounds();
        const selectedRowCount = maxRow - minRow + 1;
        const selectedColCount = maxCol - minCol + 1;
        const totalSelected = selectedRowCount * selectedColCount;
        if (!selection || totalSelected < 1) return null;

        const selectedBulkField =
          editableBulkFields.find((f) => f.name === bulkFieldName) ?? editableBulkFields[0];

        return (
          <div
            data-testid="selection-status-badge"
            className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 bg-[var(--md-sys-color-on-surface)] text-[var(--md-sys-color-surface)] px-4 py-2 rounded-full shadow-[var(--md-sys-elevation-3)] flex items-center gap-3 text-xs font-medium select-none"
          >
            {bulkEditOpen && selectedBulkField && (
              <div
                role="dialog"
                aria-label="Bulk edit selected rows"
                data-testid="grid-bulk-edit-popover"
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setBulkEditOpen(false);
                  }
                }}
                className="absolute bottom-full left-1/2 -translate-x-1/2 mb-3 w-72 rounded-2xl bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface)] border border-[var(--md-sys-color-outline-variant)]/70 shadow-[var(--md-sys-elevation-3)] p-4 text-left"
              >
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleApplyBulkEdit();
                  }}
                  className="space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[var(--md-sys-color-on-surface)]">
                      Bulk edit ({selectedRowCount} {selectedRowCount === 1 ? "row" : "rows"})
                    </span>
                    <button
                      type="button"
                      aria-label="Close bulk edit"
                      onClick={() => setBulkEditOpen(false)}
                      className="text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)] cursor-pointer px-1"
                    >
                      ✕
                    </button>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="grid-bulk-edit-field"
                      className="block text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]"
                    >
                      Field
                    </label>
                    <select
                      id="grid-bulk-edit-field"
                      data-testid="grid-bulk-edit-field"
                      value={selectedBulkField.name}
                      onChange={(e) => {
                        setBulkFieldName(e.target.value);
                        setBulkValue("");
                        setBulkBoolValue(false);
                      }}
                      className="w-full px-2.5 py-1.5 text-xs rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)] focus:border-[var(--md-sys-color-primary)] focus:outline-none"
                    >
                      {editableBulkFields.map((f) => (
                        <option key={f.name} value={f.name}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="grid-bulk-edit-value"
                      className="block text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]"
                    >
                      Value
                    </label>
                    {selectedBulkField.field_type === "Select" ? (
                      <select
                        id="grid-bulk-edit-value"
                        data-testid="grid-bulk-edit-value"
                        value={bulkValue}
                        onChange={(e) => setBulkValue(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)] focus:border-[var(--md-sys-color-primary)] focus:outline-none"
                      >
                        <option value="">Select value...</option>
                        {(selectedBulkField.select_options || []).map((rawOpt) => {
                          const opt =
                            typeof rawOpt === "string" ? { id: rawOpt, label: rawOpt } : rawOpt;
                          return (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          );
                        })}
                      </select>
                    ) : selectedBulkField.field_type === "Checkbox" ||
                      selectedBulkField.field_type === "Boolean" ? (
                      <label className="flex items-center gap-2 py-1 text-xs text-[var(--md-sys-color-on-surface)] cursor-pointer">
                        <input
                          id="grid-bulk-edit-value"
                          data-testid="grid-bulk-edit-value"
                          type="checkbox"
                          checked={bulkBoolValue}
                          onChange={(e) => setBulkBoolValue(e.target.checked)}
                          className="rounded accent-[var(--md-sys-color-primary)] h-4 w-4 cursor-pointer"
                        />
                        <span>{bulkBoolValue ? "Checked (true)" : "Unchecked (false)"}</span>
                      </label>
                    ) : (
                      <input
                        id="grid-bulk-edit-value"
                        data-testid="grid-bulk-edit-value"
                        type={getInputType(selectedBulkField.field_type)}
                        value={bulkValue}
                        onChange={(e) => setBulkValue(e.target.value)}
                        placeholder={`Enter ${selectedBulkField.label.toLowerCase()}...`}
                        className="w-full px-2.5 py-1.5 text-xs rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)] focus:border-[var(--md-sys-color-primary)] focus:outline-none"
                      />
                    )}
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setBulkEditOpen(false)}
                      className="px-3 py-1.5 rounded-full text-xs font-medium text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-state-hover)] cursor-pointer transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      data-testid="grid-bulk-edit-apply"
                      className="m3-btn-filled !py-1.5 !px-3.5 !text-xs cursor-pointer"
                    >
                      Apply to {selectedRowCount} {selectedRowCount === 1 ? "row" : "rows"}
                    </button>
                  </div>
                </form>
              </div>
            )}
            <span>
              {selectedRowCount} × {selectedColCount} {totalSelected === 1 ? "cell" : "cells"} selected ({totalSelected})
            </span>
            <div className="h-3.5 w-px bg-[var(--md-sys-color-outline)]/40" />
            {editableBulkFields.length > 0 && (
              <button
                type="button"
                data-testid="grid-bulk-edit-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  handleOpenBulkEdit();
                }}
                className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] hover:brightness-95 font-medium cursor-pointer transition-colors text-xs"
                title="Bulk edit selected rows"
              >
                Bulk edit
              </button>
            )}
            <button
              type="button"
              data-testid="grid-bulk-copy-btn"
              onClick={(e) => {
                e.stopPropagation();
                handleCopy();
              }}
              className="m3-btn-filled !py-1 !px-3 !text-xs cursor-pointer"
              title="Copy selected cells as TSV (Ctrl+C)"
            >
              📋 Copy (Ctrl+C)
            </button>
            <button
              type="button"
              data-testid="grid-bulk-clear-btn"
              onClick={(e) => {
                e.stopPropagation();
                handleClear();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--md-sys-color-surface)]/15 hover:bg-[var(--md-sys-color-surface)]/25 font-medium cursor-pointer transition-colors text-xs"
              title="Clear values (Delete)"
            >
              ✕ Clear
            </button>
          </div>
        );
      })()}
      {copyToast && (
        <div
          data-testid="grid-copy-toast"
          className="fixed top-16 right-6 z-50 bg-[var(--md-sys-color-on-surface)] text-[var(--md-sys-color-surface)] px-4 py-2.5 rounded-full text-xs font-medium shadow-[var(--md-sys-elevation-3)] flex items-center gap-2"
        >
          <span className="text-[var(--md-sys-color-ok)]">✓</span>
          <span>{copyToast}</span>
        </div>
      )}
    </div>
  );
}
