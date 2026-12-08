import React from "react";
import { AppTable, CompoundFilter, FilterClause, RowDensity, SortRule } from "./types";

export interface DataShapingToolbarProps {
  activeTable: AppTable;
  compoundFilter: CompoundFilter;
  setCompoundFilter: React.Dispatch<React.SetStateAction<CompoundFilter>>;
  isFilterPopoverOpen: boolean;
  setIsFilterPopoverOpen: React.Dispatch<React.SetStateAction<boolean>>;
  handleUpdateFilterClause: (id: string, updates: Partial<FilterClause>) => void;
  handleRemoveFilterClause: (id: string) => void;
  handleAddFilterClause: () => void;
  sortRules: SortRule[];
  setSortRules: React.Dispatch<React.SetStateAction<SortRule[]>>;
  isSortPopoverOpen: boolean;
  setIsSortPopoverOpen: React.Dispatch<React.SetStateAction<boolean>>;
  handleUpdateSortRule: (id: string, updates: Partial<SortRule>) => void;
  handleRemoveSortRule: (id: string) => void;
  handleAddSortRule: () => void;
  groupByField: string | null;
  setGroupByField: (field: string | null) => void;
  rowDensity: RowDensity;
  setRowDensity: (d: RowDensity) => void;
  tableSearchFilter: string;
  setTableSearchFilter: (s: string) => void;
  /** Leave out where a CSV cannot be stored. The button is then not shown. */
  onOpenCsvModal?: () => void;
  onExportCsv: (records: Record<string, any>[]) => void;
  /** Leave out where a new row cannot be stored. The button is then not shown. */
  onAddRow?: () => void;
}

export const DataShapingToolbar: React.FC<DataShapingToolbarProps> = ({
  activeTable,
  compoundFilter,
  setCompoundFilter,
  isFilterPopoverOpen,
  setIsFilterPopoverOpen,
  handleUpdateFilterClause,
  handleRemoveFilterClause,
  handleAddFilterClause,
  sortRules,
  setSortRules,
  isSortPopoverOpen,
  setIsSortPopoverOpen,
  handleUpdateSortRule,
  handleRemoveSortRule,
  handleAddSortRule,
  groupByField,
  setGroupByField,
  rowDensity,
  setRowDensity,
  tableSearchFilter,
  setTableSearchFilter,
  onOpenCsvModal,
  onExportCsv,
  onAddRow,
}) => {
  return (
    <div className="flex items-center justify-between flex-wrap gap-2.5 py-2.5 px-4 bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/40 rounded-2xl">
      <div className="flex items-center gap-2 flex-wrap">
        {/* COMPOUND FILTER BUTTON & POPOVER */}
        <div className="relative">
          <button
            type="button"
            data-testid="toolbar-filter-btn"
            onClick={() => {
              setIsFilterPopoverOpen((prev) => !prev);
              setIsSortPopoverOpen(false);
            }}
            className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium cursor-pointer transition-colors ${
              compoundFilter.clauses.length > 0
                ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                : "bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/70 text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70"
            }`}
          >
            <span>⚡ Filter</span>
            {compoundFilter.clauses.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)] text-[10px] font-bold">
                {compoundFilter.clauses.length}
              </span>
            )}
          </button>

          {isFilterPopoverOpen && (
            <div
              data-testid="filter-popover"
              className="absolute left-0 top-full mt-2 w-96 bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/60 rounded-2xl shadow-[var(--md-sys-elevation-3)] p-4 z-40 space-y-3 text-[var(--md-sys-color-on-surface)]"
            >
              <div className="flex items-center justify-between pb-2.5 border-b border-[var(--md-sys-color-outline-variant)]/40">
                <span className="text-xs font-semibold text-[var(--md-sys-color-on-surface)]">
                  Compound Filter Conditions
                </span>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">Match:</span>
                  <div className="inline-flex rounded-full bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/50 p-0.5">
                    <button
                      type="button"
                      onClick={() =>
                        setCompoundFilter((p) => ({ ...p, conjunction: "AND" }))
                      }
                      className={`px-2.5 py-0.5 text-[10px] font-semibold rounded-full cursor-pointer transition-colors ${
                        compoundFilter.conjunction === "AND"
                          ? "bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)]"
                          : "text-[var(--md-sys-color-on-surface-variant)]"
                      }`}
                    >
                      AND
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setCompoundFilter((p) => ({ ...p, conjunction: "OR" }))
                      }
                      className={`px-2.5 py-0.5 text-[10px] font-semibold rounded-full cursor-pointer transition-colors ${
                        compoundFilter.conjunction === "OR"
                          ? "bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)]"
                          : "text-[var(--md-sys-color-on-surface-variant)]"
                      }`}
                    >
                      OR
                    </button>
                  </div>
                </div>
              </div>

              {compoundFilter.clauses.length === 0 ? (
                <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] py-2 text-center">
                  No filter conditions configured. All rows shown.
                </p>
              ) : (
                <div className="space-y-2 max-h-60 overflow-y-auto">
                  {compoundFilter.clauses.map((clause, idx) => (
                    <div key={clause.id} className="flex items-center gap-1.5 text-xs">
                      <span className="text-[10px] text-[var(--md-sys-color-on-surface-variant)] w-8">
                        {idx === 0 ? "Where" : compoundFilter.conjunction}
                      </span>
                      <select
                        value={clause.field_name}
                        onChange={(e) =>
                          handleUpdateFilterClause(clause.id, {
                            field_name: e.target.value,
                          })
                        }
                        className="px-2.5 py-1.5 rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface)] text-xs w-28"
                      >
                        {activeTable.fields.map((f) => (
                          <option key={f.name} value={f.name}>
                            {f.label}
                          </option>
                        ))}
                      </select>
                      <select
                        value={clause.operator}
                        onChange={(e) =>
                          handleUpdateFilterClause(clause.id, {
                            operator: e.target.value as any,
                          })
                        }
                        className="px-2.5 py-1.5 rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface)] text-xs w-24"
                      >
                        <option value="equals">is</option>
                        <option value="not_equals">is not</option>
                        <option value="contains">contains</option>
                        <option value="not_contains">not contains</option>
                        <option value="greater_than">&gt;</option>
                        <option value="less_than">&lt;</option>
                        <option value="is_empty">is empty</option>
                        <option value="is_not_empty">not empty</option>
                      </select>
                      {!["is_empty", "is_not_empty"].includes(clause.operator) && (
                        <input
                          type="text"
                          value={clause.value}
                          onChange={(e) =>
                            handleUpdateFilterClause(clause.id, {
                              value: e.target.value,
                            })
                          }
                          placeholder="Value..."
                          className="px-2.5 py-1.5 rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface)] text-xs flex-1"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => handleRemoveFilterClause(clause.id)}
                        className="text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-bad)] px-1 font-bold cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-center justify-between pt-2.5 border-t border-[var(--md-sys-color-outline-variant)]/40 text-xs">
                <button
                  type="button"
                  onClick={handleAddFilterClause}
                  className="text-[var(--md-sys-color-primary)] font-semibold hover:underline cursor-pointer"
                >
                  + Add Condition
                </button>
                {compoundFilter.clauses.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setCompoundFilter({ conjunction: "AND", clauses: [] })}
                    className="text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)] text-xs cursor-pointer"
                  >
                    Clear All
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* MULTI-COLUMN SORT BUTTON & POPOVER */}
        <div className="relative">
          <button
            type="button"
            data-testid="toolbar-sort-btn"
            onClick={() => {
              setIsSortPopoverOpen((prev) => !prev);
              setIsFilterPopoverOpen(false);
            }}
            className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium cursor-pointer transition-colors ${
              sortRules.length > 0
                ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                : "bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/70 text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70"
            }`}
          >
            <span>⇅ Sort</span>
            {sortRules.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)] text-[10px] font-bold">
                {sortRules.length}
              </span>
            )}
          </button>

          {isSortPopoverOpen && (
            <div
              data-testid="sort-popover"
              className="absolute left-0 top-full mt-2 w-80 bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/60 rounded-2xl shadow-[var(--md-sys-elevation-3)] p-4 z-40 space-y-3 text-[var(--md-sys-color-on-surface)]"
            >
              <div className="flex items-center justify-between pb-2.5 border-b border-[var(--md-sys-color-outline-variant)]/40">
                <span className="text-xs font-semibold text-[var(--md-sys-color-on-surface)]">
                  Multi-Column Sorting
                </span>
                {sortRules.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSortRules([])}
                    className="text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)] text-xs cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>

              {sortRules.length === 0 ? (
                <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] py-2 text-center">
                  No sort rules active. Default ordering applied.
                </p>
              ) : (
                <div className="space-y-2">
                  {sortRules.map((rule, idx) => (
                    <div key={rule.id} className="flex items-center gap-2 text-xs">
                      <span className="text-[10px] text-[var(--md-sys-color-on-surface-variant)] w-10">
                        {idx === 0 ? "Sort by" : "Then by"}
                      </span>
                      <select
                        value={rule.field_name}
                        onChange={(e) =>
                          handleUpdateSortRule(rule.id, {
                            field_name: e.target.value,
                          })
                        }
                        className="px-2.5 py-1.5 rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface)] text-xs flex-1"
                      >
                        {activeTable.fields.map((f) => (
                          <option key={f.name} value={f.name}>
                            {f.label}
                          </option>
                        ))}
                      </select>
                      <select
                        value={rule.direction}
                        onChange={(e) =>
                          handleUpdateSortRule(rule.id, {
                            direction: e.target.value as any,
                          })
                        }
                        className="px-2.5 py-1.5 rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface)] text-xs w-24"
                      >
                        <option value="asc">Asc (A-Z)</option>
                        <option value="desc">Desc (Z-A)</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => handleRemoveSortRule(rule.id)}
                        className="text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-bad)] px-1 font-bold cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="pt-2.5 border-t border-[var(--md-sys-color-outline-variant)]/40">
                <button
                  type="button"
                  onClick={handleAddSortRule}
                  className="text-[var(--md-sys-color-primary)] font-semibold hover:underline text-xs cursor-pointer"
                >
                  + Add Sort Rule
                </button>
              </div>
            </div>
          )}
        </div>

        {/* ROW GROUPING SELECTOR */}
        <div className="flex items-center gap-1.5 text-xs">
          <span className="text-[var(--md-sys-color-on-surface-variant)]">Group by:</span>
          <select
            data-testid="toolbar-group-select"
            value={groupByField || ""}
            onChange={(e) => setGroupByField(e.target.value || null)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer transition-colors ${
              groupByField
                ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] border border-transparent"
                : "border border-[var(--md-sys-color-outline-variant)]/70 bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)]"
            }`}
          >
            <option value="">None (Ungrouped)</option>
            {activeTable.fields.map((f) => (
              <option key={f.name} value={f.name}>
                {f.label}
              </option>
            ))}
          </select>
        </div>

        {/* ROW DENSITY / HEIGHT SELECTOR */}
        <div className="flex items-center gap-1.5 text-xs">
          <span className="text-[var(--md-sys-color-on-surface-variant)]">Density:</span>
          <div className="inline-flex rounded-full border border-[var(--md-sys-color-outline-variant)]/50 p-0.5 bg-[var(--md-sys-color-surface-container-lowest)]">
            {(["compact", "medium", "tall", "extra_tall"] as RowDensity[]).map((d) => (
              <button
                key={d}
                type="button"
                data-testid={`density-btn-${d}`}
                onClick={() => setRowDensity(d)}
                className={`px-2.5 py-0.5 rounded-full text-[10px] font-semibold uppercase cursor-pointer transition-all ${
                  rowDensity === d
                    ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]"
                    : "text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)]"
                }`}
              >
                {d.replace("_", " ")}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* QUICK SEARCH */}
      <input
        type="text"
        placeholder={`Search ${activeTable.name}...`}
        value={tableSearchFilter}
        onChange={(e) => setTableSearchFilter(e.target.value)}
        className="px-4 py-1.5 rounded-full border border-transparent bg-[var(--md-sys-color-surface-container-high)] text-xs text-[var(--md-sys-color-on-surface)] placeholder-[var(--md-sys-color-on-surface-variant)] focus:outline-none focus:border-[var(--md-sys-color-primary)] focus:bg-[var(--md-sys-color-surface-container-lowest)] transition-colors w-48"
      />

      {/* CSV & RECORD ACTIONS */}
      <div className="flex items-center gap-2">
        {onOpenCsvModal && (
          <button
            type="button"
            data-testid="toolbar-import-csv-btn"
            onClick={onOpenCsvModal}
            className="px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/70 text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70 cursor-pointer flex items-center gap-1 transition-colors"
            title="Import records from CSV"
          >
            <span>📥</span>
            <span>Import CSV</span>
          </button>
        )}

        <button
          type="button"
          data-testid="toolbar-export-csv-btn"
          onClick={() => onExportCsv(activeTable.records || [])}
          className="px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/70 text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70 cursor-pointer flex items-center gap-1 transition-colors"
          title="Export table records to CSV"
        >
          <span>📤</span>
          <span>Export CSV</span>
        </button>

        {onAddRow && (
          <button
            type="button"
            data-testid="toolbar-add-record-btn"
            onClick={onAddRow}
            className="m3-btn-filled !py-1.5 !px-3.5 !text-xs cursor-pointer"
          >
            <span className="font-bold">+</span>
            <span>Add Record</span>
          </button>
        )}
      </div>
    </div>
  );
};
