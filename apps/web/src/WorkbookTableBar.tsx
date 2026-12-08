import React, { useRef } from "react";
import type { AppTable } from "./types";

export interface WorkbookTableBarProps {
  tables: AppTable[];
  activeTableId: string;
  onSelectTable: (tableId: string) => void;
  activeRecordCount?: number;
  canEditSchema?: boolean;
  onAddTable?: () => void;
}

/**
 * Material Design 3 workbook table tab strip.
 * Supports keyboard navigation (ArrowLeft / ArrowRight / Home / End),
 * subtle relationship count badges, active record count pills, and inline "+ Add table".
 */
export const WorkbookTableBar: React.FC<WorkbookTableBarProps> = ({
  tables,
  activeTableId,
  onSelectTable,
  activeRecordCount,
  canEditSchema = false,
  onAddTable,
}) => {
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  if (tables.length === 0) return null;

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    if (tables.length <= 1) return;
    let nextIndex: number | null = null;
    if (e.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % tables.length;
    } else if (e.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + tables.length) % tables.length;
    } else if (e.key === "Home") {
      nextIndex = 0;
    } else if (e.key === "End") {
      nextIndex = tables.length - 1;
    }
    if (nextIndex === null) return;
    e.preventDefault();
    const target = tables[nextIndex];
    onSelectTable(target.id);
    tabRefs.current[target.id]?.focus();
  };

  return (
    <div
      data-testid="workbook-table-bar"
      className="px-6 py-2 bg-[var(--md-sys-color-surface-container-lowest)] border-b border-[var(--md-sys-color-outline-variant)]/45 flex items-center justify-between gap-3 shrink-0"
    >
      <div
        role="tablist"
        aria-label="Workbook tables"
        className="flex items-center gap-1.5 min-w-0 max-w-full overflow-x-auto py-0.5"
      >
        {tables.map((table, idx) => {
          const isActive = table.id === activeTableId;
          const linkCount = (table.fields ?? []).filter(
            (f) => f.field_type === "Link" || f.field_type === "Relation"
          ).length;

          return (
            <button
              key={table.id}
              ref={(el) => {
                tabRefs.current[table.id] = el;
              }}
              type="button"
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              data-testid={`workbook-table-tab-${table.id}`}
              onClick={() => onSelectTable(table.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
              className={`shrink-0 whitespace-nowrap inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--md-sys-color-primary)] ${
                isActive
                  ? "bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] border-[var(--md-sys-color-primary)]/35 font-semibold shadow-[var(--md-sys-elevation-1)]"
                  : "bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)] border-transparent hover:bg-[var(--md-sys-color-surface-container-high)]/70 hover:text-[var(--md-sys-color-on-surface)]"
              }`}
            >
              {table.icon && (
                <span aria-hidden="true" className="text-xs leading-none">
                  {table.icon}
                </span>
              )}
              <span>{table.name}</span>

              {linkCount > 0 && (
                <span
                  data-testid={`workbook-table-links-${table.id}`}
                  title={`${linkCount} linked ${linkCount === 1 ? "field" : "fields"}`}
                  className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-semibold leading-none ${
                    isActive
                      ? "bg-[var(--md-sys-color-surface-container-lowest)]/75 text-[var(--md-sys-color-on-primary-container)]"
                      : "bg-[var(--md-sys-color-tertiary-container)]/75 text-[var(--md-sys-color-on-tertiary-container)]"
                  }`}
                >
                  <span aria-hidden="true">⛓</span>
                  <span>{linkCount}</span>
                </span>
              )}

              {isActive && activeRecordCount !== undefined && (
                <span
                  data-testid={`workbook-table-count-${table.id}`}
                  aria-label={`${activeRecordCount} records`}
                  className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold leading-none bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)]"
                >
                  {activeRecordCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {canEditSchema && onAddTable && (
        <button
          type="button"
          data-testid="workbook-add-table-btn"
          onClick={onAddTable}
          className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-semibold border border-dashed border-[var(--md-sys-color-outline)] text-[var(--md-sys-color-primary)] bg-[var(--md-sys-color-surface-container-lowest)] hover:bg-[var(--md-sys-color-primary-container)]/40 transition-colors cursor-pointer"
        >
          + Add table
        </button>
      )}
    </div>
  );
};
