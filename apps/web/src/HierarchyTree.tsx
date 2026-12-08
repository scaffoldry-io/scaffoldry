import React, { useMemo, useRef, useState } from "react";
import {
  datasetInOrgSubtree,
  isDatasetProtected,
  type NavigatorDataset,
  type OrgTreeNode,
} from "./navigatorApi";

export interface HierarchyTreeProps {
  orgs: OrgTreeNode[];
  datasets: NavigatorDataset[];
  selectedOrgId: string | null;
  onSelectOrg: (orgId: string | null) => void;
  selectedCategory: string | null;
  onSelectCategory: (category: string | null) => void;
  selectedDepartment: string;
  onSelectDepartment: (dept: string) => void;
  loading?: boolean;
  errorMessage?: string | null;
  onRetry?: () => void;
}

interface TreeBranch {
  node: OrgTreeNode;
  children: TreeBranch[];
  datasetCount: number;
  hasProtected: boolean;
}

const ORG_TYPE_RANK: Record<string, number> = {
  Institution: 0,
  College: 1,
  Department: 2,
  Center: 3,
  Program: 4,
};

function orgTypeBadgeClass(orgType: string): string {
  switch (orgType) {
    case "Institution":
      return "bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)]";
    case "College":
      return "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]";
    case "Department":
      return "bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)]";
    default:
      return "bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface-variant)]";
  }
}

function buildOrgForest(orgs: OrgTreeNode[], datasets: NavigatorDataset[]): TreeBranch[] {
  const byId = new Map(orgs.map((o) => [o.id, o]));
  const childrenMap = new Map<string | null, OrgTreeNode[]>();

  for (const org of orgs) {
    const effectiveParent = org.parent_id && byId.has(org.parent_id) ? org.parent_id : null;
    const list = childrenMap.get(effectiveParent) ?? [];
    list.push(org);
    childrenMap.set(effectiveParent, list);
  }

  const sortNodes = (list: OrgTreeNode[]) =>
    [...list].sort((a, b) => {
      const ra = ORG_TYPE_RANK[a.org_type] ?? 9;
      const rb = ORG_TYPE_RANK[b.org_type] ?? 9;
      if (ra !== rb) return ra - rb;
      return a.name.localeCompare(b.name);
    });

  const buildBranch = (node: OrgTreeNode, ancestors: Set<string>): TreeBranch => {
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(node.id);
    const rawChildren = sortNodes(childrenMap.get(node.id) ?? []).filter((c) => !nextAncestors.has(c.id));
    const children = rawChildren.map((child) => buildBranch(child, nextAncestors));
    const matching = datasets.filter((ds) => datasetInOrgSubtree(ds, node.id, orgs));
    const hasProtected = matching.some((ds) => isDatasetProtected(ds));
    return {
      node,
      children,
      datasetCount: matching.length,
      hasProtected,
    };
  };

  return sortNodes(childrenMap.get(null) ?? []).map((root) => buildBranch(root, new Set()));
}

export const HierarchyTree: React.FC<HierarchyTreeProps> = ({
  orgs,
  datasets,
  selectedOrgId,
  onSelectOrg,
  selectedCategory,
  onSelectCategory,
  selectedDepartment,
  onSelectDepartment,
  loading = false,
  errorMessage = null,
  onRetry,
}) => {
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const treeRef = useRef<HTMLDivElement>(null);

  const forest = useMemo(() => buildOrgForest(orgs, datasets), [orgs, datasets]);

  const categories = useMemo(() => {
    const counts = new Map<string, { id: string; name: string; count: number }>();
    for (const ds of datasets) {
      for (const cat of ds.categories ?? []) {
        const existing = counts.get(cat.id);
        if (existing) existing.count += 1;
        else counts.set(cat.id, { id: cat.id, name: cat.name, count: 1 });
      }
    }
    return Array.from(counts.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [datasets]);

  const domains = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ds of datasets) {
      if (!ds.department) continue;
      counts.set(ds.department, (counts.get(ds.department) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [datasets]);

  const totalProtected = useMemo(
    () => datasets.filter((ds) => isDatasetProtected(ds)).length,
    [datasets],
  );

  const toggleExpanded = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const focusSiblingItem = (currentEl: HTMLElement, delta: number) => {
    const items = Array.from(
      treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [],
    );
    const idx = items.indexOf(currentEl);
    if (idx === -1) return;
    const nextIdx = Math.max(0, Math.min(items.length - 1, idx + delta));
    items[nextIdx]?.focus();
  };

  const focusBoundaryItem = (which: "first" | "last") => {
    const items = Array.from(
      treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [],
    );
    if (items.length === 0) return;
    (which === "first" ? items[0] : items[items.length - 1])?.focus();
  };

  const handleNodeKeyDown = (
    e: React.KeyboardEvent<HTMLDivElement>,
    branch: TreeBranch,
    parentId: string | null,
  ) => {
    const hasChildren = branch.children.length > 0;
    const isExpanded = !collapsedIds.has(branch.node.id);

    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelectOrg(branch.node.id);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusSiblingItem(e.currentTarget, 1);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      focusSiblingItem(e.currentTarget, -1);
      return;
    }
    if (e.key === "Home") {
      e.preventDefault();
      focusBoundaryItem("first");
      return;
    }
    if (e.key === "End") {
      e.preventDefault();
      focusBoundaryItem("last");
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      if (hasChildren && !isExpanded) {
        toggleExpanded(branch.node.id);
      } else if (hasChildren && isExpanded) {
        focusSiblingItem(e.currentTarget, 1);
      }
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (hasChildren && isExpanded) {
        toggleExpanded(branch.node.id);
      } else if (parentId) {
        treeRef.current
          ?.querySelector<HTMLElement>(`[data-testid="org-node-${parentId}"]`)
          ?.focus();
      }
    }
  };

  const renderBranch = (branch: TreeBranch, depth: number, parentId: string | null) => {
    const { node, children, datasetCount, hasProtected } = branch;
    const hasChildren = children.length > 0;
    const isExpanded = !collapsedIds.has(node.id);
    const isSelected = selectedOrgId === node.id;

    return (
      <div key={node.id} className="select-none">
        <div
          role="treeitem"
          tabIndex={0}
          aria-level={depth + 1}
          aria-selected={isSelected}
          aria-expanded={hasChildren ? isExpanded : undefined}
          data-testid={`org-node-${node.id}`}
          onClick={() => onSelectOrg(node.id)}
          onKeyDown={(e) => handleNodeKeyDown(e, branch, parentId)}
          style={{ paddingLeft: `${depth * 14 + 10}px` }}
          className={`group flex items-center gap-1.5 pr-2.5 py-2 rounded-2xl text-xs cursor-pointer transition-all outline-none focus-visible:ring-2 focus-visible:ring-[var(--md-sys-color-primary)] ${
            isSelected
              ? "m3-pill-active shadow-[var(--md-sys-elevation-1)]"
              : "text-[var(--md-sys-color-on-surface)] hover:bg-[var(--md-sys-color-surface-container-high)]/75"
          }`}
        >
          {hasChildren ? (
            <button
              type="button"
              tabIndex={-1}
              aria-label={isExpanded ? `Collapse ${node.name}` : `Expand ${node.name}`}
              onClick={(e) => {
                e.stopPropagation();
                toggleExpanded(node.id);
              }}
              className="w-5 h-5 inline-flex items-center justify-center rounded-full text-[10px] text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-state-hover)] shrink-0 cursor-pointer"
            >
              <span aria-hidden="true">{isExpanded ? "▾" : "▸"}</span>
            </button>
          ) : (
            <span className="w-5 h-5 inline-flex items-center justify-center text-[10px] text-[var(--md-sys-color-outline)] shrink-0" aria-hidden="true">
              •
            </span>
          )}

          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="font-medium truncate">{node.name}</span>
              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded-md bg-[var(--md-sys-color-surface-container)] text-[var(--md-sys-color-on-surface-variant)] shrink-0">
                {node.code}
              </span>
            </div>
            <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
              <span
                className={`text-[10px] px-1.5 py-0.25 rounded-full font-medium ${orgTypeBadgeClass(
                  node.org_type,
                )}`}
              >
                {node.org_type}
              </span>
              {hasProtected && (
                <span
                  data-testid={`org-sensitive-${node.id}`}
                  className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.25 rounded-full bg-[var(--md-sys-color-bad-container)] text-[var(--md-sys-color-on-bad-container)] font-medium"
                >
                  <span
                    aria-hidden="true"
                    className="w-1.5 h-1.5 rounded-full bg-[var(--md-sys-color-bad)] inline-block"
                  />
                  <span>Protected</span>
                </span>
              )}
            </div>
          </div>

          <span
            data-testid={`org-count-${node.id}`}
            className={`px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold shrink-0 ${
              isSelected
                ? "bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)]"
                : "bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface-variant)]"
            }`}
          >
            {datasetCount}
          </span>
        </div>

        {hasChildren && isExpanded && (
          <div role="group" className="mt-0.5 space-y-0.5">
            {children.map((child) => renderBranch(child, depth + 1, node.id))}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside
      aria-label="Taxonomy and organizational hierarchy"
      className="flex flex-col gap-4 p-3.5 bg-[var(--md-sys-color-surface-container-lowest)]/70 h-full overflow-y-auto"
    >
      {/* Organizational Tree Section */}
      <div>
        <div className="flex items-center justify-between px-1 mb-2">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)]">
            Unit Hierarchy
          </h2>
          {totalProtected > 0 && (
            <span className="inline-flex items-center gap-1 text-[10px] text-[var(--md-sys-color-on-surface-variant)]">
              <span
                aria-hidden="true"
                className="w-1.5 h-1.5 rounded-full bg-[var(--md-sys-color-bad)] inline-block"
              />
              <span>{totalProtected} protected</span>
            </span>
          )}
        </div>

        <div
          ref={treeRef}
          role="tree"
          aria-label="Organizational hierarchy"
          className="space-y-1"
        >
          {/* All units root option */}
          <div
            role="treeitem"
            tabIndex={0}
            aria-level={1}
            aria-selected={selectedOrgId === null}
            data-testid="org-tree-all"
            onClick={() => onSelectOrg(null)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onSelectOrg(null);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                focusSiblingItem(e.currentTarget, 1);
              } else if (e.key === "End") {
                e.preventDefault();
                focusBoundaryItem("last");
              }
            }}
            className={`flex items-center justify-between gap-2 px-3 py-2 rounded-2xl text-xs cursor-pointer transition-all outline-none focus-visible:ring-2 focus-visible:ring-[var(--md-sys-color-primary)] ${
              selectedOrgId === null
                ? "m3-pill-active shadow-[var(--md-sys-elevation-1)]"
                : "text-[var(--md-sys-color-on-surface)] hover:bg-[var(--md-sys-color-surface-container-high)]/75"
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <span aria-hidden="true" className="text-sm leading-none">
                🏛️
              </span>
              <span className="font-semibold truncate">All units</span>
            </div>
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold shrink-0 ${
                selectedOrgId === null
                  ? "bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)]"
                  : "bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface-variant)]"
              }`}
            >
              {datasets.length}
            </span>
          </div>

          {loading && (
            <p className="px-3 py-2 text-xs text-[var(--md-sys-color-on-surface-variant)]">
              Loading unit tree…
            </p>
          )}

          {!loading && errorMessage && (
            <div
              role="status"
              data-testid="org-tree-error"
              className="mx-1 my-1.5 p-2.5 rounded-xl bg-[var(--md-sys-color-warn-container)] text-[var(--md-sys-color-on-warn-container)] text-[11px] space-y-1.5"
            >
              <p className="font-medium">Unit hierarchy unavailable: {errorMessage}</p>
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="underline font-semibold cursor-pointer"
                >
                  Retry
                </button>
              )}
            </div>
          )}

          {!loading && !errorMessage && forest.length === 0 && (
            <p className="px-3 py-2 text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
              No unit nodes loaded.
            </p>
          )}

          {forest.map((root) => renderBranch(root, 0, null))}
        </div>
      </div>

      {/* Taxonomy Chips Strip: Sensitivity Categories & Data Domains */}
      {(categories.length > 0 || domains.length > 0) && (
        <div
          aria-label="Taxonomy filters"
          className="pt-3 border-t border-[var(--md-sys-color-outline-variant)]/40 space-y-3"
        >
          {categories.length > 0 && (
            <div>
              <div className="flex items-center justify-between px-1 mb-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)]">
                  Sensitivity Taxonomy
                </span>
                {selectedCategory && (
                  <button
                    type="button"
                    onClick={() => onSelectCategory(null)}
                    className="text-[11px] text-[var(--md-sys-color-primary)] hover:underline cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {categories.map((cat) => {
                  const active = selectedCategory === cat.id;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      aria-pressed={active}
                      data-testid={`taxonomy-category-${cat.id}`}
                      onClick={() => onSelectCategory(active ? null : cat.id)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer transition-colors border ${
                        active
                          ? "bg-[var(--md-sys-color-bad-container)] text-[var(--md-sys-color-on-bad-container)] border-[var(--md-sys-color-bad)]/40 font-semibold"
                          : "bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)] border-[var(--md-sys-color-outline-variant)]/50 hover:bg-[var(--md-sys-color-surface-container-high)]"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="w-1.5 h-1.5 rounded-full bg-[var(--md-sys-color-bad)]"
                      />
                      <span>{cat.name}</span>
                      <span className="font-mono text-[10px] opacity-80">{cat.count}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {domains.length > 0 && (
            <div>
              <div className="flex items-center justify-between px-1 mb-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)]">
                  Data Domains
                </span>
                {selectedDepartment !== "all" && (
                  <button
                    type="button"
                    onClick={() => onSelectDepartment("all")}
                    className="text-[11px] text-[var(--md-sys-color-primary)] hover:underline cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {domains.map((domain) => {
                  const active =
                    selectedDepartment !== "all" &&
                    selectedDepartment.toLowerCase() === domain.name.toLowerCase();
                  return (
                    <button
                      key={domain.name}
                      type="button"
                      aria-pressed={active}
                      data-testid={`taxonomy-domain-${domain.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
                      onClick={() => onSelectDepartment(active ? "all" : domain.name)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer transition-colors border ${
                        active
                          ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] border-[var(--md-sys-color-secondary)]/40 font-semibold"
                          : "bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)] border-[var(--md-sys-color-outline-variant)]/50 hover:bg-[var(--md-sys-color-surface-container-high)]"
                      }`}
                    >
                      <span>{domain.name}</span>
                      <span className="font-mono text-[10px] opacity-80">({domain.count})</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );
};
