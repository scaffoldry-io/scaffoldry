import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

export interface CommandPaletteItem {
  id: string;
  label: string;
  subtitle?: string;
  group: string;
  keywords?: string[];
  onSelect: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  items: CommandPaletteItem[];
  placeholder?: string;
}

export function CommandPalette({
  open,
  onClose,
  items,
  placeholder = "Search screens, controls, or actions...",
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    previouslyFocusedRef.current = document.activeElement as HTMLElement | null;
    setQuery("");
    setActiveIndex(0);
    inputRef.current?.focus();

    return () => {
      previouslyFocusedRef.current?.focus();
    };
  }, [open]);

  const { grouped, flatItems } = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    const filtered = normalized
      ? items.filter((item) => {
          const haystack = [
            item.label,
            item.subtitle ?? "",
            item.group,
            ...(item.keywords ?? []),
          ]
            .join(" ")
            .toLowerCase();
          return haystack.includes(normalized);
        })
      : items;

    const groupMap = new Map<string, CommandPaletteItem[]>();
    for (const item of filtered) {
      const existing = groupMap.get(item.group);
      if (existing) {
        existing.push(item);
      } else {
        groupMap.set(item.group, [item]);
      }
    }

    const groups: { name: string; items: CommandPaletteItem[] }[] = [];
    const ordered: CommandPaletteItem[] = [];
    for (const [name, groupItems] of groupMap.entries()) {
      groups.push({ name, items: groupItems });
      ordered.push(...groupItems);
    }

    return { grouped: groups, flatItems: ordered };
  }, [items, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  const selectItem = (item: CommandPaletteItem) => {
    item.onSelect();
    onClose();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }

    if (flatItems.length === 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % flatItems.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + flatItems.length) % flatItems.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = flatItems[activeIndex];
      if (target) {
        selectItem(target);
      }
    }
  };

  const activeItem = flatItems[activeIndex];
  let runningIndex = 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 bg-[var(--md-sys-color-scrim)] backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Quick navigation"
        onKeyDown={handleKeyDown}
        className="w-full max-w-xl rounded-3xl bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)] border border-[var(--md-sys-color-outline-variant)] shadow-[var(--md-sys-elevation-3)] overflow-hidden flex flex-col"
      >
        {/* Search header */}
        <div className="flex items-center gap-3 px-5 py-4 border-b border-[var(--md-sys-color-outline-variant)]/70 bg-[var(--md-sys-color-surface-container-low)]/60">
          <span
            aria-hidden="true"
            className="text-[var(--md-sys-color-on-surface-variant)] text-base select-none"
          >
            ⌕
          </span>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={placeholder}
            aria-label="Quick navigation search"
            aria-activedescendant={activeItem ? `cp-item-${activeItem.id}` : undefined}
            className="flex-1 bg-transparent text-sm text-[var(--md-sys-color-on-surface)] placeholder:text-[var(--md-sys-color-on-surface-variant)] focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close quick navigation"
            className="px-2.5 py-1 text-xs font-medium rounded-full bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)] transition-colors"
          >
            Esc
          </button>
        </div>

        {/* Results list */}
        <div
          role="listbox"
          aria-label="Navigation results"
          className="max-h-[55vh] overflow-y-auto p-3 space-y-3"
        >
          {flatItems.length === 0 ? (
            <div className="py-10 px-6 text-center">
              <p className="text-sm font-medium text-[var(--md-sys-color-on-surface)]">
                No matching destinations
              </p>
              <p className="mt-1 text-xs text-[var(--md-sys-color-on-surface-variant)]">
                Try a different keyword, control ID, or section name.
              </p>
            </div>
          ) : (
            grouped.map((group) => (
              <div key={group.name} className="space-y-1">
                <div className="px-3 pt-1 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)]">
                  {group.name}
                </div>
                {group.items.map((item) => {
                  const idx = runningIndex++;
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={item.id}
                      id={`cp-item-${item.id}`}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => selectItem(item)}
                      className={`w-full text-left px-3.5 py-2.5 rounded-2xl flex items-center justify-between gap-3 transition-colors ${
                        isActive
                          ? "bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)]"
                          : "text-[var(--md-sys-color-on-surface)] hover:bg-[var(--md-sys-color-surface-container-low)]"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium truncate">{item.label}</div>
                        {item.subtitle && (
                          <div
                            className={`text-xs truncate mt-0.5 ${
                              isActive
                                ? "text-[var(--md-sys-color-on-primary-container)]/80"
                                : "text-[var(--md-sys-color-on-surface-variant)]"
                            }`}
                          >
                            {item.subtitle}
                          </div>
                        )}
                      </div>
                      {isActive && (
                        <span
                          aria-hidden="true"
                          className="text-xs font-medium shrink-0 opacity-80"
                        >
                          ↵
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        {/* Footer hints */}
        <div className="px-5 py-2.5 border-t border-[var(--md-sys-color-outline-variant)]/60 bg-[var(--md-sys-color-surface-container-low)]/50 flex items-center justify-between text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
          <div className="flex items-center gap-3">
            <span>↑↓ Navigate</span>
            <span>↵ Open</span>
          </div>
          <span>Esc Close</span>
        </div>
      </div>
    </div>
  );
}
