import { useCallback, useEffect, useRef, useState } from "react";
import { apiClient, ApiError, type AppRecord } from "./api";
import { dataGovernanceApi, type UpcomingLabelChange } from "./dataGovernanceApi";
import { presenceAfter, subscribe, type LiveEvent, type PresenceState } from "./realtime";
import { explainError } from "./ui/explainError";

/** The words for an error, as one sentence pair. */
function sayError(e: unknown): string {
  const x = explainError(e);
  return [x.message, x.next].filter(Boolean).join(" ");
}

/** The text shown when a save lost to someone else's: the usual conflict message. */
export const CONFLICT_NOTICE = sayError(new ApiError(409, "conflict", { code: "version_conflict" }));
export const RESYNC_NOTICE = "Reloaded: changes may have been missed.";
export const REMOVED_NOTICE = "Removed by someone else.";
/** How long a row stays marked after someone else changed it. */
export const HIGHLIGHT_MS = 4000;
/** How often the desk tells the server it still has the app open. The server drops anyone silent for 45 seconds. */
export const PRESENCE_PING_MS = 15_000;

/** The cell a person is typing in. */
export interface EditingCell {
  recordId: string;
  fieldName: string;
}

/** One row's field changes in a batched write. */
export interface RecordBatchPatch {
  recordId: string;
  changes: Record<string, unknown>;
}

/** Supports both full-record saves `save(id, data, batchId?)` and single-field saves `save(id, fieldName, value, batchId?)`. */
export type SaveRecordFn = {
  (id: string, data: Record<string, unknown>, batchId?: string): Promise<void>;
  (id: string, fieldName: string, value: unknown, batchId?: string): Promise<void>;
};

function newBatchUuid(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/[x]/g, () => Math.floor(Math.random() * 16).toString(16));
}

/** The names of the fields whose values differ. */
function changedFields(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...names].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
}

/**
 * The stored rows of one app. Nothing is invented: before the load finishes, or when it fails, there are no rows.
 * A save names the version it read. On a conflict the row is reloaded and the typed value is not sent again.
 *
 * Real-time phase 2: the rows follow the app's event stream while the view is open. A loaded row that someone else
 * changed is fetched again and marked for a moment. A change to a row that is not loaded is counted, for a Refresh.
 * A cell being typed in keeps its draft: the save then names the version the person began with, and the server's
 * version check decides.
 */
export function useAppRecords(slug: string | null, tableId?: string) {
  const [records, setRecords] = useState<AppRecord[]>([]);
  const [upcomingChanges, setUpcomingChanges] = useState<UpcomingLabelChange[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Rows someone else just changed. */
  const [updatedByOthers, setUpdatedByOthers] = useState<ReadonlySet<string>>(new Set());
  /** The rows that are not loaded and changed since the last load. A row counts once however often it changed. */
  const [outside, setOutside] = useState<ReadonlySet<string>>(new Set());
  /** A short message about what someone else did: a removed row, or a reload. */
  const [liveNotice, setLiveNotice] = useState<string | null>(null);
  /** The cell under edit, when someone else changed its value meanwhile. */
  const [changedUnderEdit, setChangedUnderEdit] = useState<EditingCell | null>(null);

  const recordsRef = useRef<AppRecord[]>([]);
  recordsRef.current = records;
  const editing = useRef<EditingCell | null>(null);
  /** The version a draft was begun on, for a row whose edited value changed underneath it. */
  const heldVersion = useRef(new Map<string, number>());
  /** This person's writes still waiting for an answer. Their events can arrive first, and are not someone else's. */
  const saving = useRef(new Set<string>());
  const deleting = useRef(new Set<string>());

  const load = useCallback(async () => {
    if (!slug) {
      setRecords([]);
      setUpcomingChanges([]);
      return;
    }
    setLoading(true);
    setError(null);
    setOutside(new Set());
    try {
      if (tableId) {
        const page = await dataGovernanceApi.listTableRecords(slug, tableId);
        setRecords(Array.isArray(page?.records) ? page.records : []);
        setUpcomingChanges(Array.isArray(page?.upcoming_changes) ? page.upcoming_changes : []);
      } else {
        setRecords(await apiClient.listRecords(slug));
        setUpcomingChanges([]);
      }
    } catch (e) {
      setRecords([]);
      setUpcomingChanges([]);
      setError(e instanceof Error ? e.message : "The records could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [slug, tableId]);

  useEffect(() => {
    void load();
  }, [load]);

  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const mark = useCallback((id: string) => {
    setUpdatedByOthers((prev) => new Set(prev).add(id));
    const t = setTimeout(() => {
      timers.current.delete(t);
      setUpdatedByOthers((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }, HIGHLIGHT_MS);
    timers.current.add(t);
  }, []);

  const onLive = useCallback(
    async (e: LiveEvent) => {
      if (!slug) return;
      if (e.event === "resync") {
        await load();
        setLiveNotice(RESYNC_NOTICE);
        return;
      }
      if (e.event !== "change") return;
      const id = String(e.data?.record ?? "");
      const version = Number(e.data?.version ?? 0);
      const held = recordsRef.current.find((r) => r.id === id);
      if (e.data?.kind === "delete") {
        // A row this view does not hold, or one this person is deleting, needs nothing.
        if (!held || deleting.current.has(id)) return;
        setRecords((prev) => prev.filter((r) => r.id !== id));
        setLiveNotice(REMOVED_NOTICE);
        return;
      }
      if (!held) {
        setOutside((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
        return;
      }
      // The echo of this person's own save: the row already has this version, or the save has not answered yet.
      if (version <= held.version || saving.current.has(id)) return;
      let fresh: AppRecord;
      try {
        fresh = await apiClient.getRecord(slug, id, tableId);
      } catch {
        return;
      }
      const cell = editing.current;
      if (cell && cell.recordId === id && changedFields(held.data, fresh.data).includes(cell.fieldName)) {
        if (!heldVersion.current.has(id)) heldVersion.current.set(id, held.version);
        setChangedUnderEdit(cell);
      }
      setRecords((prev) => prev.map((r) => (r.id === id ? fresh : r)));
      mark(id);
    },
    [slug, tableId, load, mark]
  );

  /** Who else has the app open, and this stream's id. */
  const [presence, setPresence] = useState<PresenceState>({ present: [] });

  const onLiveRef = useRef(onLive);
  onLiveRef.current = onLive;
  useEffect(() => {
    if (!slug) return;
    setPresence({ present: [] });
    return subscribe(slug, (e) => {
      if (e.event === "presence") setPresence((s) => presenceAfter(s, e));
      else void onLiveRef.current(e);
    });
  }, [slug]);

  // While the stream is open, ping so the others keep seeing this person.
  useEffect(() => {
    const stream = presence.stream;
    if (!slug || !stream) return;
    const timer = setInterval(() => {
      apiClient.pingPresence(slug, stream).catch(() => {
        // Stop pinging, and say so. Others may stop seeing this person.
        clearInterval(timer);
        setLiveNotice("Others may no longer see that you have this app open. Reload the page to reconnect.");
      });
    }, PRESENCE_PING_MS);
    return () => clearInterval(timer);
  }, [slug, presence.stream]);

  /** The view says which cell is being typed in, or none. */
  const setEditing = useCallback((cell: EditingCell | null) => {
    editing.current = cell;
    if (!cell) setChangedUnderEdit(null);
  }, []);

  /** Reloads from the first page and clears the count of changes elsewhere. */
  const refresh = useCallback(async () => {
    await load();
  }, [load]);

  const create = useCallback(
    async (data: Record<string, unknown>, batchId?: string) => {
      if (!slug) throw new Error("No app is open.");
      const created = await apiClient.createRecord(slug, data, { batchId, tableId });
      setRecords((prev) => [created, ...prev]);
      // Its event may have come first and been counted as a change elsewhere.
      setOutside((prev) => {
        if (!prev.has(created.id)) return prev;
        const next = new Set(prev);
        next.delete(created.id);
        return next;
      });
      return created;
    },
    [slug, tableId]
  );

  const save: SaveRecordFn = useCallback(
    async (
      id: string,
      dataOrField: Record<string, unknown> | string,
      valueOrBatchId?: unknown,
      maybeBatchId?: string
    ) => {
      if (!slug) throw new Error("No app is open.");
      const current = recordsRef.current.find((r) => r.id === id);
      if (!current) throw new Error("That record is not loaded.");
      const data: Record<string, unknown> =
        typeof dataOrField === "string"
          ? { ...current.data, [dataOrField]: valueOrBatchId }
          : dataOrField;
      const batchId =
        typeof dataOrField === "string"
          ? maybeBatchId
          : typeof valueOrBatchId === "string"
            ? valueOrBatchId
            : undefined;
      // A draft whose value someone else changed meanwhile is saved on the version it began with.
      const version = heldVersion.current.get(id) ?? current.version;
      heldVersion.current.delete(id);
      setChangedUnderEdit(null);
      saving.current.add(id);
      try {
        const saved = await apiClient.updateRecord(slug, id, version, data, { batchId, tableId });
        setRecords((prev) => prev.map((r) => (r.id === id ? saved : r)));
        setNotice(null);
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          const fresh = await apiClient.getRecord(slug, id, tableId);
          setRecords((prev) => prev.map((r) => (r.id === id ? fresh : r)));
          setNotice(sayError(e));
          return;
        }
        throw e;
      } finally {
        saving.current.delete(id);
      }
    },
    [slug, tableId]
  ) as SaveRecordFn;

  /**
   * Coalesces multiple field edits targeting the same record into one PATCH per row,
   * sharing one UUID `x-scaffoldry-batch` header so the whole operation can be undone as one.
   */
  const saveBatch = useCallback(
    async (patches: RecordBatchPatch[], batchId?: string): Promise<void> => {
      if (!slug) throw new Error("No app is open.");
      if (patches.length === 0) return;

      const effectiveBatchId = batchId || newBatchUuid();
      const coalesced = new Map<string, Record<string, unknown>>();
      for (const patch of patches) {
        const existing = coalesced.get(patch.recordId);
        if (existing) {
          Object.assign(existing, patch.changes);
        } else {
          coalesced.set(patch.recordId, { ...patch.changes });
        }
      }

      const updatedMap = new Map<string, AppRecord>();
      let conflictNotice: string | null = null;
      setChangedUnderEdit(null);

      try {
        for (const [recordId, changes] of coalesced.entries()) {
          const current = recordsRef.current.find((r) => r.id === recordId);
          if (!current) continue;
          const version = heldVersion.current.get(recordId) ?? current.version;
          heldVersion.current.delete(recordId);
          const mergedData = { ...current.data, ...changes };
          saving.current.add(recordId);
          try {
            const saved = await apiClient.updateRecord(slug, recordId, version, mergedData, {
              batchId: effectiveBatchId,
              tableId,
            });
            updatedMap.set(recordId, saved);
          } catch (e) {
            if (e instanceof ApiError && e.status === 409) {
              const fresh = await apiClient.getRecord(slug, recordId, tableId);
              updatedMap.set(recordId, fresh);
              conflictNotice = sayError(e);
            } else {
              throw e;
            }
          } finally {
            saving.current.delete(recordId);
          }
        }
      } finally {
        if (updatedMap.size > 0) {
          setRecords((prev) => prev.map((r) => updatedMap.get(r.id) ?? r));
        }
      }

      setNotice(conflictNotice);
    },
    [slug, tableId]
  );

  /** Asks the server to undo a batch of record changes and reloads the current table rows. */
  const undoBatch = useCallback(
    async (batchId: string): Promise<{ batch_id: string; records: number }> => {
      if (!slug) throw new Error("No app is open.");
      const result = await apiClient.undoBatch(slug, batchId);
      await load();
      return result;
    },
    [slug, load]
  );

  const remove = useCallback(
    async (id: string) => {
      if (!slug) throw new Error("No app is open.");
      deleting.current.add(id);
      try {
        await apiClient.deleteRecord(slug, id, tableId);
      } finally {
        deleting.current.delete(id);
      }
      setRecords((prev) => prev.filter((r) => r.id !== id));
    },
    [slug, tableId]
  );

  return {
    records,
    upcomingChanges,
    loading,
    error,
    notice,
    clearNotice: () => setNotice(null),
    reload: load,
    create,
    save,
    saveBatch,
    undoBatch,
    remove,
    updatedByOthers,
    outsideChanges: outside.size,
    refresh,
    liveNotice,
    clearLiveNotice: () => setLiveNotice(null),
    present: presence.present,
    changedUnderEdit,
    setEditing,
  };
}
