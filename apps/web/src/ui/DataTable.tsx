import { useState, useEffect, useCallback, type ReactNode } from "react";
import {
  useReactTable,
  getCoreRowModel,
  flexRender,
  type ColumnDef,
} from "@tanstack/react-table";
import { Skeleton } from "./Skeleton";
import { ErrorState } from "./ErrorState";
import { EmptyState } from "./EmptyState";

export type DataTableColumn<TData, TValue = unknown> = ColumnDef<TData, TValue> & {
  sortKey?: string;
};

export interface DataTableProps<TData> {
  columns: DataTableColumn<TData, unknown>[];
  load: (
    cursor?: string,
    search?: string,
    filters?: Record<string, unknown>,
    sortKey?: string,
    sortDesc?: boolean
  ) => Promise<{ rows: TData[]; next_cursor?: string }>;
  rowKey?: keyof TData | ((row: TData) => string);
  onRowOpen?: (row: TData) => void;
  filters?: ReactNode;
  emptyState?: ReactNode;
  filterValues?: Record<string, unknown>;
  /** The toolbar's CSV button saves the rows loaded so far. A screen with a server-side export turns it off. */
  clientExport?: boolean;
}

export function DataTable<TData>({
  columns,
  load,
  rowKey,
  onRowOpen,
  filters,
  emptyState,
  filterValues,
  clientExport = true,
}: DataTableProps<TData>) {
  const [rows, setRows] = useState<TData[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<string | undefined>(undefined);
  const [sortDesc, setSortDesc] = useState(false);

  const fetchInitial = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await load(undefined, search || undefined, filterValues, sortKey, sortDesc);
      setRows(res.rows);
      setNextCursor(res.next_cursor);
    } catch (err: unknown) {
      setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setLoading(false);
    }
  }, [load, search, filterValues, sortKey, sortDesc]);

  useEffect(() => {
    fetchInitial();
  }, [fetchInitial]);

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await load(nextCursor, search || undefined, filterValues, sortKey, sortDesc);
      setRows((prev) => [...prev, ...res.rows]);
      setNextCursor(res.next_cursor);
    } catch (err: unknown) {
      setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setLoadingMore(false);
    }
  };

  const handleSort = (key: string) => {
    if (sortKey === key) {
      if (sortDesc) {
        setSortKey(undefined);
        setSortDesc(false);
      } else {
        setSortDesc(true);
      }
    } else {
      setSortKey(key);
      setSortDesc(false);
    }
  };

  const handleExportCsv = () => {
    if (rows.length === 0) return;
    const leafCols = table.getVisibleLeafColumns();
    const headers = leafCols.map((c) =>
      typeof c.columnDef.header === "string" ? c.columnDef.header : c.id
    );
    const lines = [headers.join(",")];
    for (const r of rows) {
      const vals = leafCols.map((c) => {
        const val = (r as Record<string, unknown>)[c.id] ?? "";
        return JSON.stringify(String(val));
      });
      lines.push(vals.join(","));
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "export.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const getRowId = (originalRow: TData, index: number) => {
    if (typeof rowKey === "function") return rowKey(originalRow);
    if (typeof rowKey === "string") return String(originalRow[rowKey]);
    return String(index);
  };

  const table = useReactTable({
    data: rows,
    columns: columns as ColumnDef<TData, unknown>[],
    getCoreRowModel: getCoreRowModel(),
    getRowId,
  });

  return (
    <div className="space-y-4">
      {/* Toolbar: Search, Filters, Export */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="flex flex-1 flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search..."
              aria-label="Search records"
              className="w-full text-sm rounded-full border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface)] placeholder:text-[var(--md-sys-color-on-surface-variant)] px-4 py-2 transition-colors focus:outline-none focus:border-[var(--md-sys-color-primary)] focus:bg-[var(--md-sys-color-surface-container-lowest)]"
            />
          </div>
          {filters}
        </div>
        {clientExport && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={rows.length === 0}
              className="px-4 py-2 text-xs font-medium rounded-full border border-[var(--md-sys-color-outline)] text-[var(--md-sys-color-primary)] hover:bg-[var(--md-sys-state-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              Export CSV
            </button>
          </div>
        )}
      </div>

      {/* Main Table / States */}
      {error ? (
        <ErrorState error={error} onRetry={fetchInitial} />
      ) : loading ? (
        <div className="p-5 space-y-3 rounded-2xl border border-[var(--md-sys-color-outline-variant)]/70 bg-[var(--md-sys-color-surface-container-lowest)]">
          <Skeleton rows={6} className="h-9 w-full" />
        </div>
      ) : rows.length === 0 ? (
        emptyState || (
          <EmptyState title="No records" description="No matching records were found." />
        )
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-[var(--md-sys-color-outline-variant)]/80 bg-[var(--md-sys-color-surface-container-lowest)] shadow-[var(--md-sys-elevation-1)]">
          <table className="min-w-full divide-y divide-[var(--md-sys-color-outline-variant)]/60 text-left text-sm">
            <thead className="bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)] font-medium">
              {table.getHeaderGroups().map((headerGroup) => (
                <tr key={headerGroup.id}>
                  {headerGroup.headers.map((header) => {
                    const colDef = header.column.columnDef as DataTableColumn<TData>;
                    const sk = colDef.sortKey;
                    return (
                      <th
                        key={header.id}
                        scope="col"
                        className="px-5 py-3.5 text-xs font-semibold tracking-wide uppercase select-none"
                      >
                        <div className="flex items-center gap-1.5">
                          <span>
                            {header.isPlaceholder
                              ? null
                              : flexRender(
                                  header.column.columnDef.header,
                                  header.getContext()
                                )}
                          </span>
                          {sk && (
                            <button
                              type="button"
                              onClick={() => handleSort(sk)}
                              aria-label={`Sort by ${sk}`}
                              className="text-xs px-1.5 py-0.5 rounded-full text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-state-hover)] hover:text-[var(--md-sys-color-on-surface)] transition-colors"
                            >
                              {sortKey === sk ? (sortDesc ? "▼" : "▲") : "↕"}
                            </button>
                          )}
                        </div>
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>
            <tbody className="divide-y divide-[var(--md-sys-color-outline-variant)]/50 bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)]">
              {table.getRowModel().rows.map((row) => (
                <tr
                  key={row.id}
                  tabIndex={0}
                  onClick={() => onRowOpen?.(row.original)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      onRowOpen?.(row.original);
                    }
                  }}
                  className={`hover:bg-[var(--md-sys-color-surface-container-low)]/80 focus:bg-[var(--md-sys-color-primary-container)]/35 focus:outline-none transition-colors ${
                    onRowOpen ? "cursor-pointer" : ""
                  }`}
                >
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} className="px-5 py-3.5 whitespace-nowrap">
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Load More Button */}
      {nextCursor && !loading && (
        <div className="flex justify-center pt-2">
          <button
            type="button"
            onClick={handleLoadMore}
            disabled={loadingMore}
            className="m3-btn-tonal text-sm"
          >
            {loadingMore ? "Loading..." : "Load more"}
          </button>
        </div>
      )}
    </div>
  );
}
