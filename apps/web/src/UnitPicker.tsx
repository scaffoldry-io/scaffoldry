import React, { useState, useMemo, useRef, useEffect, useId } from "react";
import {
  buildOrgUnitBreadcrumb,
  filterUnitsByHierarchy,
  rankNearestUnits,
  resolveOrgUnit,
  type OrgUnitOption,
} from "./gridValidation";

export interface UnitPickerProps {
  id?: string;
  value: string;
  onChange: (unitId: string) => void;
  units: OrgUnitOption[];
  hierarchy?: string;
  defaultUnitId?: string;
  required?: boolean;
  label?: string;
  placeholder?: string;
  error?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  compact?: boolean;
  autoFocus?: boolean;
  onBlur?: () => void;
  onEscape?: () => void;
}

export const UnitPicker: React.FC<UnitPickerProps> = ({
  id,
  value,
  onChange,
  units,
  hierarchy,
  defaultUnitId,
  required = false,
  label = "Organization unit",
  placeholder = "Search governed units by name or code…",
  error,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  compact = false,
  autoFocus = false,
  onBlur,
  onEscape,
}) => {
  const generatedId = useId();
  const inputId = id ?? `unit-picker-${generatedId}`;
  const listboxId = `${inputId}-listbox`;
  const hintId = `${inputId}-default-hint`;

  const scopedUnits = useMemo(
    () => filterUnitsByHierarchy(units, hierarchy),
    [units, hierarchy]
  );

  const selectedUnit = useMemo(
    () => resolveOrgUnit(value, units, hierarchy),
    [value, units, hierarchy]
  );

  const defaultUnit = useMemo(
    () => (defaultUnitId ? resolveOrgUnit(defaultUnitId, units, hierarchy) : undefined),
    [defaultUnitId, units, hierarchy]
  );

  const displayOfSelected = selectedUnit
    ? `${selectedUnit.name} (${selectedUnit.code})`
    : value;

  const [query, setQuery] = useState<string>(displayOfSelected);
  const [open, setOpen] = useState<boolean>(autoFocus);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setQuery(selectedUnit ? `${selectedUnit.name} (${selectedUnit.code})` : value);
  }, [value, selectedUnit]);

  useEffect(() => {
    if (autoFocus && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [autoFocus]);

  const trimmedQuery = query.trim().toLowerCase();

  const filteredUnits = useMemo(() => {
    if (!trimmedQuery) return scopedUnits;
    // When query equals the formatted selected unit string, show full list so user can switch easily
    if (selectedUnit && trimmedQuery === `${selectedUnit.name} (${selectedUnit.code})`.toLowerCase()) {
      return scopedUnits;
    }
    return scopedUnits.filter((unit) => {
      const breadcrumb = buildOrgUnitBreadcrumb(unit, units).toLowerCase();
      return (
        unit.name.toLowerCase().includes(trimmedQuery) ||
        unit.code.toLowerCase().includes(trimmedQuery) ||
        unit.id.toLowerCase().includes(trimmedQuery) ||
        breadcrumb.includes(trimmedQuery)
      );
    });
  }, [scopedUnits, units, trimmedQuery, selectedUnit]);

  const nearestSuggestions = useMemo(() => {
    if (!trimmedQuery || filteredUnits.length > 0) return [];
    return rankNearestUnits(query, scopedUnits);
  }, [query, trimmedQuery, filteredUnits.length, scopedUnits]);

  useEffect(() => {
    setHighlightedIndex(0);
  }, [trimmedQuery, open]);

  const selectUnit = (unit: OrgUnitOption) => {
    onChange(unit.id);
    setQuery(`${unit.name} (${unit.code})`);
    setOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    const items = filteredUnits.length > 0 ? filteredUnits : nearestSuggestions;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      if (items.length > 0) {
        setHighlightedIndex((prev) => (prev + 1) % items.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      if (items.length > 0) {
        setHighlightedIndex((prev) => (prev - 1 + items.length) % items.length);
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (open && items.length > 0 && items[highlightedIndex]) {
        selectUnit(items[highlightedIndex]);
      } else if (trimmedQuery === "") {
        onChange("");
        setOpen(false);
      } else {
        const exact = resolveOrgUnit(query, scopedUnits);
        if (exact) {
          selectUnit(exact);
        } else {
          onChange(query.trim());
          setOpen(false);
        }
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      onEscape?.();
    }
  };

  const handleBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    if (containerRef.current && containerRef.current.contains(e.relatedTarget as Node | null)) {
      return;
    }
    setOpen(false);
    const trimmed = query.trim();
    if (!trimmed) {
      if (value !== "") onChange("");
    } else if (!selectedUnit || trimmed !== `${selectedUnit.name} (${selectedUnit.code})`) {
      const exact = resolveOrgUnit(trimmed, scopedUnits);
      if (exact) {
        if (value !== exact.id) onChange(exact.id);
      } else if (value !== trimmed) {
        onChange(trimmed);
      }
    }
    onBlur?.();
  };

  const activeOptionId =
    open && filteredUnits.length > 0 && filteredUnits[highlightedIndex]
      ? `${listboxId}-opt-${filteredUnits[highlightedIndex].id}`
      : undefined;

  const showDefaultHint = Boolean(defaultUnit && !required && !compact);
  const describedBy = [ariaDescribedBy, showDefaultHint ? hintId : undefined]
    .filter(Boolean)
    .join(" ") || undefined;

  return (
    <div
      ref={containerRef}
      className="relative w-full"
      onBlur={handleBlur}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="relative flex items-center">
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          aria-label={label}
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-activedescendant={activeOptionId}
          aria-describedby={describedBy}
          aria-invalid={ariaInvalid ?? Boolean(error)}
          required={required}
          value={query}
          placeholder={placeholder}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            const next = e.target.value;
            setQuery(next);
            setOpen(true);
            if (next.trim() === "") {
              onChange("");
            } else {
              const exact = resolveOrgUnit(next, scopedUnits);
              onChange(exact ? exact.id : next);
            }
          }}
          onKeyDown={handleKeyDown}
          className={
            compact
              ? "w-full px-2 py-1 pr-7 text-xs rounded-lg border border-[var(--md-sys-color-primary)] bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)] focus:outline-none"
              : "w-full px-3.5 py-2.5 pr-9 rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] text-sm text-[var(--md-sys-color-on-surface)] focus:outline-none focus:border-[var(--md-sys-color-primary)] transition-colors"
          }
        />
        {query && (
          <button
            type="button"
            aria-label="Clear unit"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setQuery("");
              onChange("");
              setOpen(true);
              inputRef.current?.focus();
            }}
            className="absolute right-2.5 text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)] text-xs p-0.5 rounded-full cursor-pointer"
          >
            ✕
          </button>
        )}
      </div>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={`${label} options`}
          className="absolute z-50 left-0 right-0 top-full mt-1.5 min-w-[260px] max-h-64 overflow-y-auto rounded-2xl bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/70 shadow-[var(--md-sys-elevation-3)] p-1.5 space-y-1 text-xs"
        >
          {filteredUnits.length > 0 ? (
            filteredUnits.map((unit, idx) => {
              const isSelected = selectedUnit?.id === unit.id;
              const isHighlighted = idx === highlightedIndex;
              const breadcrumb = buildOrgUnitBreadcrumb(unit, units);
              return (
                <button
                  key={unit.id}
                  id={`${listboxId}-opt-${unit.id}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setHighlightedIndex(idx)}
                  onClick={() => selectUnit(unit)}
                  className={`w-full text-left px-3 py-2 rounded-xl flex flex-col gap-0.5 cursor-pointer transition-colors ${
                    isSelected
                      ? "bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)]"
                      : isHighlighted
                        ? "bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface)]"
                        : "hover:bg-[var(--md-sys-state-hover)] text-[var(--md-sys-color-on-surface)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold truncate">{unit.name}</span>
                    <span className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]">
                      {unit.code}
                    </span>
                  </div>
                  <span className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] truncate">
                    {breadcrumb}
                  </span>
                </button>
              );
            })
          ) : (
            <div className="p-2.5 space-y-2">
              <div className="flex items-start gap-1.5 text-[var(--md-sys-color-on-warn-container)] bg-[var(--md-sys-color-warn-container)]/70 rounded-xl px-2.5 py-2">
                <span aria-hidden="true" className="font-bold">⚠</span>
                <span>
                  No exact unit match for &ldquo;{query.trim()}&rdquo;.
                  {nearestSuggestions.length > 0 ? " Did you mean:" : ""}
                </span>
              </div>
              {nearestSuggestions.length > 0 && (
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Nearest unit suggestions">
                  {nearestSuggestions.map((unit) => (
                    <button
                      key={unit.id}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => selectUnit(unit)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] hover:brightness-95 font-medium text-xs cursor-pointer transition-all"
                    >
                      <span>{unit.name} ({unit.code})</span>
                    </button>
                  ))}
                </div>
              )}
              {scopedUnits.length === 0 && (
                <p className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                  No governed units are available in this hierarchy.
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {showDefaultHint && defaultUnit && (
        <p
          id={hintId}
          className="mt-1 text-[11px] text-[var(--md-sys-color-on-surface-variant)]"
        >
          Leave blank to use dataset default: {defaultUnit.name} ({defaultUnit.code})
        </p>
      )}
    </div>
  );
};
